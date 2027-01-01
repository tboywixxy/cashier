-- Backdated quick reports and atomic duplicate protection. Apply after migration 048.
begin;

-- Availability includes legacy device reports as well as quick-form reports.
grant select on public.device_shift_reports to service_role;

-- Keep optional date arguments compatible with older callers, without overload ambiguity.
drop function public.submit_quick_cashier_report(uuid,uuid,uuid,text,jsonb,uuid);
drop function public.submit_quick_confirmer_report(uuid,uuid,text,jsonb,jsonb,uuid);
drop function public.submit_quick_remittance(uuid,uuid,text,text,numeric,text,uuid);

create function public.quick_report_date_internal(p_company uuid,p_stage text,p_period text,p_device uuid,p_slot text,p_clear uuid,p_date date)
returns date language plpgsql security definer set search_path = '' as $$
declare d date; today date := public.company_business_today(p_company);
begin
  if p_clear is not null then
    d := public.report_submission_date_internal(p_company,p_stage,p_period,p_device,p_slot,p_clear);
    if p_date is not null and p_date <> d then raise exception 'Choose the date from the cleared report'; end if;
  else d := coalesce(p_date,today);
  end if;
  if d is null or d > today or d < date '0001-01-01' then raise exception 'Choose a valid report date, today or earlier.'; end if;
  return d;
end $$;
revoke all on function public.quick_report_date_internal(uuid,text,text,uuid,text,uuid,date) from public,anon,authenticated,service_role;

create function public.quick_cashier_submitted_internal(p_shift uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.device_shifts where id = p_shift and status in ('finished','closing_review','closed'))
    or exists(select 1 from public.staff_daily_money_reports where shift_id = p_shift)
    or exists(select 1 from public.device_shift_reports where shift_id = p_shift);
$$;
revoke all on function public.quick_cashier_submitted_internal(uuid) from public,anon,authenticated,service_role;

create function public.submit_quick_cashier_report(p_company uuid,p_actor uuid,p_device uuid,p_period text,p_lines jsonb,p_clear uuid default null,p_date date default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare d date; s public.device_shifts%rowtype; prior_id uuid; line jsonb; report_id uuid; actor_name text;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company::text,48));
  if p_period is null or p_period not in ('morning','night') or not public.app_entitled(p_company)
    or not exists(select 1 from public.profiles where id = p_actor and company_id = p_company and role = 'cashier' and active)
    or not exists(select 1 from public.devices where id = p_device and company_id = p_company and active) then raise exception 'Invalid report selection'; end if;
  d := public.quick_report_date_internal(p_company,'cashier',p_period,p_device,null,p_clear,p_date);
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0
    or jsonb_array_length(p_lines) <> (select count(*) from public.balance_types where company_id = p_company and active)
    or (select count(distinct r->>'balance_type_id') from jsonb_array_elements(p_lines) r) <> jsonb_array_length(p_lines)
    or exists(select 1 from jsonb_array_elements(p_lines) r where not exists(select 1 from public.balance_types where id = (r->>'balance_type_id')::uuid and company_id = p_company and active)) then
    raise exception 'Enter all active money types'; end if;
  select full_name into actor_name from public.profiles where id = p_actor;
  select * into s from public.device_shifts where company_id = p_company and device_id = p_device and business_date = d and period = p_period for update;
  if found then
    if public.quick_cashier_submitted_internal(s.id) then raise exception 'This device already has a report for the selected date and shift. Ask your admin to clear it first.'; end if;
    if s.cashier_id is not null and s.cashier_id <> p_actor then raise exception 'This device and shift has already been submitted by another cashier.'; end if;
    update public.device_shifts set cashier_id = p_actor,status = 'finished',started_at = now(),ended_at = now() where id = s.id;
  else
    select id into prior_id from public.device_shifts where company_id = p_company and device_id = p_device
      and (business_date < d or (business_date = d and period = 'morning' and p_period = 'night'))
      order by business_date desc,period desc limit 1;
    if exists(select 1 from public.device_shifts where previous_shift_id = prior_id) then prior_id := null; end if;
    insert into public.device_shifts(company_id,device_id,cashier_id,business_date,period,status,assigned_by,previous_shift_id,started_at,ended_at)
      values(p_company,p_device,p_actor,d,p_period,'finished',p_actor,prior_id,now(),now()) returning * into s;
  end if;
  for line in select value from jsonb_array_elements(p_lines) loop
    insert into public.device_shift_balances(company_id,shift_id,balance_type_id,opening_amount,opening_reason,actual_closing)
      values(p_company,s.id,(line->>'balance_type_id')::uuid,(line->>'opening')::numeric,'',(line->>'remaining')::numeric)
      on conflict (shift_id,balance_type_id) do update set opening_amount = excluded.opening_amount,actual_closing = excluded.actual_closing;
    insert into public.staff_daily_money_reports(company_id,actor_id,shift_id,period,business_date,balance_type_id,opening,received,spent,remaining)
      values(p_company,p_actor,s.id,p_period,d,(line->>'balance_type_id')::uuid,(line->>'opening')::numeric,(line->>'received')::numeric,(line->>'spent')::numeric,(line->>'remaining')::numeric) returning id into report_id;
    insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
      values(p_company,p_actor,p_actor,'staff.money_reported',report_id,line || jsonb_build_object('actor_name',actor_name,'business_date',d,'shift_id',s.id,'period',p_period,'clear_id',p_clear));
  end loop;
  return s.id;
end $$;
revoke all on function public.submit_quick_cashier_report(uuid,uuid,uuid,text,jsonb,uuid,date) from public,anon,authenticated;
grant execute on function public.submit_quick_cashier_report(uuid,uuid,uuid,text,jsonb,uuid,date) to service_role;

create function public.submit_quick_confirmer_report(p_company uuid,p_actor uuid,p_period text,p_lines jsonb,p_transfers jsonb,p_clear uuid default null,p_date date default null)
returns void language plpgsql security definer set search_path = '' as $$
declare d date; line jsonb; report_id uuid; allocation_id uuid; actor_name text; s public.device_shifts%rowtype; prior_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company::text,48));
  if p_period is null or p_period not in ('morning','night') or not public.app_entitled(p_company)
    or not exists(select 1 from public.profiles where id = p_actor and company_id = p_company and role = 'confirmer' and active) then raise exception 'Invalid report selection'; end if;
  d := public.quick_report_date_internal(p_company,'confirmer',p_period,null,null,p_clear,p_date);
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0
    or jsonb_array_length(p_lines) <> (select count(*) from public.balance_types where company_id = p_company and active)
    or (select count(distinct r->>'balance_type_id') from jsonb_array_elements(p_lines) r) <> jsonb_array_length(p_lines)
    or exists(select 1 from jsonb_array_elements(p_lines) r where not exists(select 1 from public.balance_types where id = (r->>'balance_type_id')::uuid and company_id = p_company and active)) then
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

create function public.submit_quick_remittance(p_company uuid,p_actor uuid,p_stage text,p_slot text,p_amount numeric,p_notes text,p_clear uuid default null,p_date date default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare d date; shift_period text; reporter text; report_channel text; seat integer; existing public.boss_remittance_reports%rowtype; actor_name text; report_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company::text,48));
  if p_slot is null or p_slot not in ('12pm','5pm','5am') or p_stage is null or p_stage not in ('telecel','customer-care')
    or not public.app_entitled(p_company) then raise exception 'Invalid report selection'; end if;
  shift_period := case when p_slot = '5am' then 'night' else 'morning' end;
  reporter := case when p_stage = 'telecel' then 'confirmer' else 'customer_care' end;
  report_channel := case when p_stage = 'telecel' then 'telecel' else 'mtn' end;
  select full_name into actor_name from public.profiles where id = p_actor and company_id = p_company and role = reporter and active;
  if not found then raise exception 'Invalid staff member'; end if;
  d := public.quick_report_date_internal(p_company,p_stage,shift_period,null,p_slot,p_clear,p_date);
  select * into existing from public.boss_remittance_reports where company_id = p_company and business_date = d
    and reporter_role = reporter and channel = report_channel and report_slot = p_slot
    and (actor_id = p_actor or lower(btrim(staff_name)) = lower(btrim(actor_name))) limit 1;
  if p_clear is not null then
    select slot_seat into seat from public.admin_report_clears where id = p_clear;
    if existing.id is not null and existing.slot_seat <> seat then raise exception 'This person already submitted in another staff tab for this time'; end if;
  else
    select n into seat from generate_series(1,case when p_stage = 'telecel' then 1 else 2 end) n where not exists(
      select 1 from public.boss_remittance_reports r where company_id = p_company and business_date = d and reporter_role = reporter and channel = report_channel and report_slot = p_slot and slot_seat = n
    ) order by n limit 1;
  end if;
  if existing.id is not null then raise exception 'You already submitted for the selected date and report time. Ask your admin to clear it first.'; end if;
  if seat is null or exists(select 1 from public.boss_remittance_reports r where company_id = p_company and business_date = d and reporter_role = reporter and channel = report_channel and report_slot = p_slot and slot_seat = seat and actor_id <> p_actor)
    then raise exception 'This report time has already been submitted. Ask your admin to clear it first.'; end if;
  insert into public.boss_remittance_reports(company_id,actor_id,reporter_role,channel,business_date,period,report_slot,slot_seat,staff_name,amount,notes)
    values(p_company,p_actor,reporter,report_channel,d,shift_period,p_slot,seat,actor_name,p_amount,p_notes)
    returning id into report_id;
  insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
    values(p_company,p_actor,p_actor,case when p_stage = 'telecel' then 'confirmer.telecel_reported' else 'customer_care.mtn_reported' end,report_id,
      jsonb_build_object('actor_name',actor_name,'business_date',d,'period',shift_period,'report_slot',p_slot,'slot_seat',seat,'channel',report_channel,'amount',p_amount,'notes',p_notes,'clear_id',p_clear));
  return seat;
end $$;
revoke all on function public.submit_quick_remittance(uuid,uuid,text,text,numeric,text,uuid,date) from public,anon,authenticated;
grant execute on function public.submit_quick_remittance(uuid,uuid,text,text,numeric,text,uuid,date) to service_role;

notify pgrst, 'reload schema';
commit;
