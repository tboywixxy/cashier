-- Temporary Voda routing: admin records the total sent to a device shift.
-- Keep Voda active for cashier reports; pause it only on confirmer entry forms.
begin;

alter table public.balance_types add column confirmer_enabled boolean not null default true;
update public.balance_types set confirmer_enabled = false where lower(btrim(name)) in ('voda','vodafone');

create function public.initialize_voda_routing() returns trigger
language plpgsql set search_path = '' as $$
begin
  if lower(btrim(new.name)) in ('voda','vodafone') then new.confirmer_enabled := false; end if;
  return new;
end $$;
create trigger initialize_voda_routing before insert or update of name on public.balance_types
  for each row execute function public.initialize_voda_routing();
revoke all on function public.initialize_voda_routing() from public,anon,authenticated,service_role;

create function public.guard_confirmer_money_type() returns trigger
language plpgsql security definer set search_path = '' as $$
declare enabled boolean; person uuid;
begin
  select confirmer_enabled into enabled from public.balance_types where id = new.balance_type_id and company_id = new.company_id;
  if enabled is distinct from false then return new; end if;
  if tg_table_name = 'allocations' then
    if public.app_role() = 'company_admin' and public.app_company_id() = new.company_id then
      -- Existing admin table edits must also attribute new Voda transfers to admin.
      new.created_by := auth.uid();
      return new;
    end if;
    person := new.created_by;
  else
    if new.shift_id is not null or public.app_role() = 'company_admin' then return new; end if;
    person := new.actor_id;
  end if;
  if exists(select 1 from public.profiles where id = person and company_id = new.company_id and role = 'confirmer') then
    raise exception 'Voda is currently recorded by admin. Refresh your report form.';
  end if;
  return new;
end $$;
revoke all on function public.guard_confirmer_money_type() from public,anon,authenticated,service_role;
create trigger a_guard_confirmer_money_type before insert on public.allocations
  for each row execute function public.guard_confirmer_money_type();
create trigger a_guard_confirmer_money_type before insert on public.staff_daily_money_reports
  for each row execute function public.guard_confirmer_money_type();

create function public.admin_set_voda_sent(p_device uuid,p_period text,p_date date,p_type uuid,p_amount numeric,p_expected numeric)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid();
  s public.device_shifts%rowtype; prior_id uuid; current_total numeric; remaining numeric;
  transfer_id uuid; entry record; corrected numeric; editor_name text;
  old_edit_setting text := current_setting('app.admin_report_edit',true);
begin
  if public.app_role() is distinct from 'company_admin' or company is null or actor is null
    or not public.app_account_enabled() or not public.app_entitled(company) then raise exception 'Not allowed'; end if;
  if p_period is null or p_period not in ('morning','night') or p_date is null
    or p_date > public.company_business_today(company) or p_date < date '0001-01-01' then raise exception 'Invalid report selection'; end if;
  if p_amount is null or p_amount::text in ('NaN','Infinity','-Infinity') or p_amount < 0 or p_amount <> round(p_amount,2) or p_amount >= 1000000000000000000
    or p_expected is null or p_expected::text in ('NaN','Infinity','-Infinity') or p_expected < 0 or p_expected <> round(p_expected,2) or p_expected >= 1000000000000000000
    then raise exception 'Enter valid amounts'; end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company and active and not confirmer_enabled)
    then raise exception 'Choose the Voda money type'; end if;
  if not exists(select 1 from public.devices where id = p_device and company_id = company and active)
    then raise exception 'Choose an active device'; end if;
  -- Shared with quick submissions and clearing. Two saves set one total, never add it twice.
  perform pg_advisory_xact_lock(hashtextextended(company::text,48));
  select * into s from public.device_shifts where company_id = company and device_id = p_device and business_date = p_date and period = p_period for update;
  if not found then
    if p_expected <> 0 then raise exception 'Voda records changed. Refresh and try again.'; end if;
    if p_amount = 0 then return null; end if;
    select id into prior_id from public.device_shifts where company_id = company and device_id = p_device
      and (business_date < p_date or (business_date = p_date and period = 'morning' and p_period = 'night'))
      order by business_date desc,period desc limit 1;
    if exists(select 1 from public.device_shifts where previous_shift_id = prior_id) then prior_id := null; end if;
    insert into public.device_shifts(company_id,device_id,business_date,period,status,assigned_by,previous_shift_id)
      values(company,p_device,p_date,p_period,'assigned',actor,prior_id) returning * into s;
  end if;
  if s.status not in ('assigned','handover_review','open','finished') then raise exception 'This shift is closed to allocations'; end if;
  select coalesce(sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'allocation' and c.target_id = a.id order by c.created_at desc,c.id desc limit 1),a.amount)),0)
    into current_total
  from public.allocations a join public.profiles p on p.id = a.created_by
  where a.company_id = company and a.device_shift_id = s.id and a.balance_type_id = p_type and p.role = 'company_admin'
    and not coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_id = a.id order by e.id desc limit 1),false);
  if current_total = p_amount then return s.id; end if;
  if current_total <> p_expected then raise exception 'Voda records changed. Refresh and try again.'; end if;
  if p_amount > current_total then
    insert into public.allocations(company_id,cashier_id,business_date,device_shift_id,balance_type_id,amount,created_by)
      values(company,s.cashier_id,p_date,s.id,p_type,p_amount-current_total,actor) returning id into transfer_id;
    insert into public.transfer_responses(company_id,allocation_id,status,actor_id) values(company,transfer_id,'recorded',actor);
  else
    remaining := current_total-p_amount;
    perform set_config('app.admin_report_edit','1',true);
    for entry in
      select a.id,coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'allocation' and c.target_id = a.id order by c.created_at desc,c.id desc limit 1),a.amount) as effective
      from public.allocations a join public.profiles p on p.id = a.created_by
      where a.company_id = company and a.device_shift_id = s.id and a.balance_type_id = p_type and p.role = 'company_admin'
        and not coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_id = a.id order by e.id desc limit 1),false)
      order by a.created_at desc,a.id desc
    loop
      exit when remaining <= 0;
      if entry.effective > 0 then
        corrected := greatest(0,entry.effective-remaining);
        insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id)
          values(company,'allocation',entry.id,entry.effective,corrected,'Admin updated Voda sent total',actor);
        remaining := remaining-(entry.effective-corrected);
      end if;
    end loop;
    perform set_config('app.admin_report_edit',coalesce(old_edit_setting,''),true);
  end if;
  select full_name into editor_name from public.profiles where id = actor;
  insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
    values(company,actor,s.cashier_id,'admin.voda_sent',s.id,jsonb_build_object('actor_name',editor_name,'business_date',p_date,'period',p_period,'device_id',p_device,'balance_type_id',p_type,'previous_amount',current_total,'amount',p_amount));
  return s.id;
end $$;
revoke all on function public.admin_set_voda_sent(uuid,text,date,uuid,numeric,numeric) from public,anon,authenticated,service_role;
grant execute on function public.admin_set_voda_sent(uuid,text,date,uuid,numeric,numeric) to authenticated;

-- Confirmer forms require only the money types they currently handle.
create or replace function public.submit_quick_confirmer_report(p_company uuid,p_actor uuid,p_period text,p_lines jsonb,p_transfers jsonb,p_clear uuid default null,p_date date default null)
returns void language plpgsql security definer set search_path = '' as $$
declare d date; line jsonb; report_id uuid; allocation_id uuid; actor_name text; s public.device_shifts%rowtype; prior_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company::text,48));
  if p_period is null or p_period not in ('morning','night') or not public.app_entitled(p_company)
    or not exists(select 1 from public.profiles where id = p_actor and company_id = p_company and role = 'confirmer' and active) then raise exception 'Invalid report selection'; end if;
  d := public.quick_report_date_internal(p_company,'confirmer',p_period,null,null,p_clear,p_date);
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0
    or jsonb_array_length(p_lines) <> (select count(*) from public.balance_types where company_id = p_company and active and confirmer_enabled)
    or (select count(distinct r->>'balance_type_id') from jsonb_array_elements(p_lines) r) <> jsonb_array_length(p_lines)
    or exists(select 1 from jsonb_array_elements(p_lines) r where not exists(select 1 from public.balance_types where id = (r->>'balance_type_id')::uuid and company_id = p_company and active and confirmer_enabled)) then
    raise exception 'Enter all active money types'; end if;
  select full_name into actor_name from public.profiles where id = p_actor;
  if exists(select 1 from public.staff_daily_money_reports r join public.profiles p on p.id = r.actor_id
    where r.company_id = p_company and r.business_date = d and r.period = p_period and r.shift_id is null
      and (r.actor_id = p_actor or lower(btrim(p.full_name)) = lower(btrim(actor_name)))) then
    raise exception 'You already submitted for the selected date and shift. Ask your admin to clear it first.';
  end if;
  if jsonb_typeof(p_transfers) is distinct from 'array' then raise exception 'Invalid transfers'; end if;
  for line in select value from jsonb_array_elements(p_lines) loop
    insert into public.staff_daily_money_reports(company_id,actor_id,period,business_date,balance_type_id,opening,received,remaining)
      values(p_company,p_actor,p_period,d,(line->>'balance_type_id')::uuid,(line->>'opening')::numeric,(line->>'received')::numeric,(line->>'remaining')::numeric) returning id into report_id;
    insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
      values(p_company,p_actor,p_actor,'staff.money_reported',report_id,line || jsonb_build_object('actor_name',actor_name,'business_date',d,'period',p_period,'clear_id',p_clear));
  end loop;
  for line in select value from jsonb_array_elements(p_transfers) loop
    if not exists(select 1 from public.devices where id = (line->>'device_id')::uuid and company_id = p_company and active) then raise exception 'Invalid device'; end if;
    select * into s from public.device_shifts where company_id = p_company and device_id = (line->>'device_id')::uuid and business_date = d and period = p_period for update;
    if not found then
      select id into prior_id from public.device_shifts where company_id = p_company and device_id = (line->>'device_id')::uuid
        and (business_date < d or (business_date = d and period = 'morning' and p_period = 'night')) order by business_date desc,period desc limit 1;
      if exists(select 1 from public.device_shifts where previous_shift_id = prior_id) then prior_id := null; end if;
      insert into public.device_shifts(company_id,device_id,business_date,period,assigned_by,previous_shift_id)
        values(p_company,(line->>'device_id')::uuid,d,p_period,p_actor,prior_id) returning * into s;
    end if;
    insert into public.allocations(company_id,cashier_id,business_date,device_shift_id,balance_type_id,amount,created_by)
      values(p_company,s.cashier_id,d,s.id,(line->>'balance_type_id')::uuid,(line->>'amount')::numeric,p_actor) returning id into allocation_id;
    insert into public.transfer_responses(company_id,allocation_id,status,actor_id) values(p_company,allocation_id,'recorded',p_actor);
  end loop;
end $$;
revoke all on function public.submit_quick_confirmer_report(uuid,uuid,text,jsonb,jsonb,uuid,date) from public,anon,authenticated;
grant execute on function public.submit_quick_confirmer_report(uuid,uuid,text,jsonb,jsonb,uuid,date) to service_role;

notify pgrst, 'reload schema';
commit;
