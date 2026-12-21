-- 1. Restrict cashiers and confirmers to editing today's business date only (no past or future dates).
-- 2. Allow company_admin to edit any detail on Confirmer and Cashier report tables for any date.
begin;

create or replace function public.company_business_today(p_company uuid)
returns date language sql stable security definer set search_path = '' as $$
  select (now() at time zone coalesce((select c.timezone from public.companies c where c.id = p_company), 'Africa/Lagos'))::date;
$$;
revoke all on function public.company_business_today(uuid) from public, anon;
grant execute on function public.company_business_today(uuid) to authenticated;

create or replace function public.guard_transfer_correction() returns trigger language plpgsql security definer set search_path='' as $$
declare response public.transfer_responses%rowtype; owner_id uuid; company uuid; type_id uuid; prior numeric; remaining numeric; entry_date date;
  is_admin_report_edit boolean := current_setting('app.admin_report_edit', true) = '1' and public.app_role() = 'company_admin';
begin
  if new.target_kind not in ('funding','allocation','receipt') then return new; end if;
  if new.target_kind in ('funding','allocation') and not is_admin_report_edit and new.corrected_amount <= 0 then
    raise exception 'Transfer amount must remain positive';
  end if;
  if new.target_kind='receipt' then
    select company_id,created_by,balance_type_id,amount into company,owner_id,type_id,prior from public.receipts where id=new.target_id for update;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || owner_id::text || type_id::text,2));
    select coalesce((select corrected_amount from public.corrections where target_kind='receipt' and target_id=new.target_id order by created_at desc,id desc limit 1),prior) into prior;
    if new.corrected_amount<prior and (public.confirmer_balance_for(company,owner_id,type_id) is null or public.confirmer_balance_for(company,owner_id,type_id)<prior-new.corrected_amount) then raise exception 'Insufficient available balance for correction'; end if;
    return new;
  end if;
  if new.target_kind='funding' then
    select company_id,confirmer_id,balance_type_id,amount,business_date into company,owner_id,type_id,prior,entry_date from public.fundings where id=new.target_id for update;
    select * into response from public.transfer_responses where funding_id=new.target_id order by created_at desc,id desc limit 1;
    if not is_admin_report_edit and exists(select 1 from public.receipts where funding_id=new.target_id) then raise exception 'Confirmed transfers cannot be changed'; end if;
  else
    select company_id,created_by,balance_type_id,amount,business_date into company,owner_id,type_id,prior,entry_date from public.allocations where id=new.target_id for update;
    select * into response from public.transfer_responses where allocation_id=new.target_id order by created_at desc,id desc limit 1;
    if not is_admin_report_edit and exists(select 1 from public.acknowledgements where allocation_id=new.target_id) then raise exception 'Confirmed transfers cannot be changed'; end if;
  end if;
  if is_admin_report_edit then
    return new;
  end if;
  if public.app_role() = 'confirmer' and entry_date is distinct from public.company_business_today(company) then
    raise exception 'Only today''s records can be edited. Ask your admin to change another date.';
  end if;
  if response.id is not null and (
    response.status = 'confirmed'
    or (response.status = 'recorded' and not (new.target_kind='allocation' and public.app_role()='confirmer' and owner_id=auth.uid()))
    or exists(select 1 from public.transfer_problem_reviews where response_id=response.id)
    or (public.app_role()<>'company_admin' and not (new.target_kind='allocation' and public.app_role()='confirmer' and owner_id=auth.uid() and response.status in ('recorded','disputed')))
  ) then raise exception 'Confirmed or reviewed transfers cannot be changed'; end if;
  if new.target_kind='allocation' then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || owner_id::text || type_id::text,2));
  end if;
  return new;
end $$;

create or replace function public.record_simple_allocation(
  p_request uuid,
  p_assignment uuid,
  p_date date,
  p_type uuid,
  p_amount numeric,
  p_before numeric,
  p_after numeric
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid(); shift_id uuid; shift_row public.device_shifts%rowtype;
  result uuid; previous public.allocation_requests%rowtype;
  request_data jsonb := jsonb_build_object('assignment', p_assignment, 'date', p_date, 'type', p_type, 'amount', p_amount, 'before', p_before, 'after', p_after);
begin
  if public.app_role() <> 'confirmer' or company is null or actor is null or p_request is null or p_date is null or not public.app_entitled(company) then raise exception 'Not allowed'; end if;
  if p_date <> public.company_business_today(company) then
    raise exception 'Only today''s records can be edited. Ask your admin to change another date.';
  end if;
  if p_amount is null or p_amount::text in ('NaN', 'Infinity', '-Infinity') or p_amount <= 0 or p_amount <> round(p_amount, 2) or p_amount >= 1000000000000000000
    or (p_before is not null and (p_before::text in ('NaN', 'Infinity', '-Infinity') or p_before < 0 or p_before <> round(p_before, 2) or p_before >= 1000000000000000000))
    or (p_after is not null and (p_after::text in ('NaN', 'Infinity', '-Infinity') or p_after < 0 or p_after <> round(p_after, 2) or p_after >= 1000000000000000000)) then raise exception 'Enter valid amounts'; end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company and active) then raise exception 'Choose an active balance type'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text || p_request::text, 3));
  select * into previous from public.allocation_requests where actor_id = actor and request_id = p_request;
  if found then
    if previous.company_id <> company or previous.payload is distinct from request_data then raise exception 'This submission was already used with different details'; end if;
    return previous.allocation_id;
  end if;
  shift_id := public.ensure_assigned_device_shift(p_assignment, p_date);
  select * into shift_row from public.device_shifts where id = shift_id;
  if shift_row.status not in ('assigned', 'handover_review', 'open', 'finished') then raise exception 'This shift is closed to allocations'; end if;
  insert into public.allocations(company_id, cashier_id, business_date, device_shift_id, balance_type_id, amount, created_by, recipient_before, recipient_after)
    values(shift_row.company_id, shift_row.cashier_id, p_date, shift_id, p_type, p_amount, actor, p_before, p_after) returning id into result;
  insert into public.transfer_responses(company_id, allocation_id, status, actor_id) values(company, result, 'recorded', actor);
  insert into public.allocation_requests(company_id, actor_id, request_id, payload, allocation_id) values(company, actor, p_request, request_data, result);
  return result;
end $$;

create or replace function public.start_cashier_shift_without_opening(p_assignment uuid, p_date date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare shift_id uuid; s public.device_shifts%rowtype; count_types integer; company uuid := public.app_company_id();
begin
  if public.app_role() <> 'cashier' or auth.uid() is null or company is null or p_date is null then raise exception 'Invalid shift'; end if;
  if p_date <> public.company_business_today(company) then
    raise exception 'Only today''s shift can be started. Ask your admin to change another date.';
  end if;
  shift_id := public.ensure_assigned_device_shift(p_assignment, p_date);
  select * into s from public.device_shifts where id = shift_id and cashier_id = auth.uid() and company_id = company for update;
  if not found or not public.app_entitled(s.company_id) then raise exception 'Cannot start shift'; end if;
  if s.status = 'open' then return shift_id; end if;
  if s.status <> 'assigned' then raise exception 'Cannot start shift'; end if;
  select count(*) into count_types from public.balance_types where company_id = s.company_id and active;
  if count_types = 0 then raise exception 'No money types are available'; end if;
  insert into public.device_shift_balances(company_id, shift_id, balance_type_id, opening_amount, opening_reason)
    select s.company_id, s.id, t.id, null, '' from public.balance_types t
    where t.company_id = s.company_id and t.active;
  update public.device_shifts set status = 'open', started_at = now() where id = s.id;
  perform public.device_audit(s.company_id, s.id, s.cashier_id, 'device.shift_opened', jsonb_build_object('business_date', s.business_date, 'period', s.period));
  return shift_id;
end $$;

create or replace function public.finish_simple_cashier_shift(p_shift uuid)
returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; b public.device_shift_balances%rowtype; last_amount numeric;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() and cashier_id=auth.uid() for update;
  if not found or public.app_role()<>'cashier' or not public.app_entitled(s.company_id) then raise exception 'This shift is not available'; end if;
  if s.business_date <> public.company_business_today(s.company_id) then
    raise exception 'Only today''s shift can be finished. Ask your admin to change another date.';
  end if;
  if s.status='finished' then return; end if;
  if s.status<>'open' then raise exception 'This shift is not open'; end if;
  if not exists(select 1 from public.device_shift_balances where shift_id=s.id) then raise exception 'No starting balances were recorded'; end if;
  for b in select sb.* from public.device_shift_balances sb join public.balance_types bt on bt.id=sb.balance_type_id where sb.shift_id=s.id order by sb.balance_type_id for update of sb loop
    if not exists(select 1 from public.staff_daily_money_reports r where r.shift_id=s.id and r.actor_id=auth.uid() and r.balance_type_id=b.balance_type_id) then raise exception 'Enter money received and money left for each type before finishing'; end if;
    select remaining into last_amount from public.staff_daily_money_reports where shift_id=s.id and actor_id=auth.uid() and balance_type_id=b.balance_type_id order by created_at desc,id desc limit 1;
    if last_amount is null then raise exception 'Enter the money left for each type before finishing'; end if;
    update public.device_shift_balances set actual_closing=last_amount where id=b.id;
  end loop;
  update public.device_shifts set status='finished',ended_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.shift_finished',jsonb_build_object('business_date',s.business_date,'period',s.period));
end $$;

create or replace function public.record_staff_daily_money(
  p_date date,
  p_shift uuid,
  p_type uuid,
  p_received numeric,
  p_remaining numeric,
  p_period text default 'morning',
  p_spent numeric default null,
  p_opening numeric default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid(); role_name text := public.app_role();
  result uuid; s public.device_shifts%rowtype; report_period text := coalesce(nullif(trim(p_period), ''), 'morning');
begin
  if company is null or actor is null or p_date is null or role_name not in ('confirmer', 'cashier') or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if p_date <> public.company_business_today(company) then
    raise exception 'Only today''s records can be edited. Ask your admin to change another date.';
  end if;
  if p_received is null or p_received::text in ('NaN', 'Infinity', '-Infinity') or p_received < 0 or p_received <> round(p_received, 2) or p_received >= 1000000000000000000
    or p_remaining is null or p_remaining::text in ('NaN', 'Infinity', '-Infinity') or p_remaining < 0 or p_remaining <> round(p_remaining, 2) or p_remaining >= 1000000000000000000
    or (p_spent is not null and (p_spent::text in ('NaN', 'Infinity', '-Infinity') or p_spent < 0 or p_spent <> round(p_spent, 2) or p_spent >= 1000000000000000000))
    or (p_opening is not null and (p_opening::text in ('NaN', 'Infinity', '-Infinity') or p_opening < 0 or p_opening <> round(p_opening, 2) or p_opening >= 1000000000000000000))
  then
    raise exception 'Enter valid amounts';
  end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company and (active or role_name = 'cashier')) then
    raise exception 'Choose an active balance type';
  end if;
  if role_name = 'confirmer' then
    if p_shift is not null or p_spent is not null then raise exception 'Invalid report'; end if;
    if report_period not in ('morning', 'night') then raise exception 'Choose Morning or Night shift'; end if;
  else
    select * into s from public.device_shifts where id = p_shift and company_id = company and cashier_id = actor and business_date = p_date for update;
    if not found or s.status not in ('open', 'finished') or not exists(select 1 from public.device_shift_balances b where b.shift_id = s.id and b.balance_type_id = p_type) then
      raise exception 'This shift is not open';
    end if;
    report_period := s.period;
    if s.status = 'finished' then
      if not exists (select 1 from public.staff_daily_money_reports where shift_id = s.id and actor_id = actor and balance_type_id = p_type)
        or exists (select 1 from public.device_shifts where previous_shift_id = s.id) then
        raise exception 'This shift report can no longer be edited';
      end if;
      update public.device_shift_balances set actual_closing = p_remaining where shift_id = s.id and balance_type_id = p_type;
    else
      perform public.record_cashier_wallet(p_shift, p_type, p_remaining);
    end if;
  end if;
  insert into public.staff_daily_money_reports(company_id, actor_id, shift_id, period, business_date, balance_type_id, opening, received, remaining, spent)
    values(company, actor, p_shift, report_period, p_date, p_type, p_opening, p_received, p_remaining, p_spent) returning id into result;
  perform public.device_audit(company, result, actor, 'staff.money_reported',
    jsonb_strip_nulls(jsonb_build_object(
      'business_date', p_date,
      'shift_id', p_shift,
      'period', report_period,
      'balance_type_id', p_type,
      'opening', p_opening::text,
      'received', p_received::text,
      'spent', p_spent::text,
      'remaining', p_remaining::text
    )));
  return result;
end $$;

-- Admin-only RPC to edit any detail on Confirmer or Cashier report tables for any date.
create or replace function public.admin_edit_staff_report(
  p_date date,
  p_period text,
  p_person uuid,
  p_shift uuid,
  p_type uuid,
  p_opening numeric,
  p_received numeric,
  p_remaining numeric,
  p_spent numeric default null,
  p_sent numeric default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid();
  report_period text := coalesce(nullif(trim(p_period), ''), 'morning');
  s public.device_shifts%rowtype; result uuid;
  v_current numeric := 0; v_delta numeric; v_eff numeric; v_reduce numeric; v_new_amount numeric;
  v_transfer_id uuid; v_sender uuid; v_rec record;
  editor_name text; affected_name text;
begin
  if public.app_role() <> 'company_admin' or company is null or actor is null or p_date is null or p_person is null or p_type is null or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if report_period not in ('morning', 'night') then
    raise exception 'Choose Morning or Night shift';
  end if;
  if p_received is null or p_received::text in ('NaN', 'Infinity', '-Infinity') or p_received < 0 or p_received <> round(p_received, 2) or p_received >= 1000000000000000000
    or p_remaining is null or p_remaining::text in ('NaN', 'Infinity', '-Infinity') or p_remaining < 0 or p_remaining <> round(p_remaining, 2) or p_remaining >= 1000000000000000000
    or (p_opening is not null and (p_opening::text in ('NaN', 'Infinity', '-Infinity') or p_opening < 0 or p_opening <> round(p_opening, 2) or p_opening >= 1000000000000000000))
    or (p_spent is not null and (p_spent::text in ('NaN', 'Infinity', '-Infinity') or p_spent < 0 or p_spent <> round(p_spent, 2) or p_spent >= 1000000000000000000))
    or (p_sent is not null and (p_sent::text in ('NaN', 'Infinity', '-Infinity') or p_sent < 0 or p_sent <> round(p_sent, 2) or p_sent >= 1000000000000000000))
  then
    raise exception 'Enter valid amounts';
  end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company) then
    raise exception 'Invalid balance type';
  end if;

  if p_shift is null then
    if p_spent is not null then raise exception 'Invalid report'; end if;
    if not exists(select 1 from public.profiles where id = p_person and company_id = company and role = 'confirmer') then
      raise exception 'Invalid confirmer';
    end if;
    if p_sent is not null then
      select coalesce(sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'funding' and c.target_id = f.id order by c.created_at desc, c.id desc limit 1), f.amount)), 0)
        into v_current
      from public.fundings f
      where f.company_id = company and f.confirmer_id = p_person and f.business_date = p_date and f.period = report_period and f.balance_type_id = p_type
        and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_id = f.id order by e.id desc limit 1), false) = false;
      if p_sent > v_current then
        insert into public.fundings(company_id, confirmer_id, balance_type_id, business_date, period, amount, created_by)
          values(company, p_person, p_type, p_date, report_period, p_sent - v_current, actor) returning id into v_transfer_id;
        insert into public.transfer_responses(company_id, funding_id, status, actor_id) values(company, v_transfer_id, 'recorded', actor);
      elsif p_sent < v_current then
        perform set_config('app.admin_report_edit', '1', true);
        v_delta := v_current - p_sent;
        for v_rec in
          select f.id, coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'funding' and c.target_id = f.id order by c.created_at desc, c.id desc limit 1), f.amount) as eff
          from public.fundings f
          where f.company_id = company and f.confirmer_id = p_person and f.business_date = p_date and f.period = report_period and f.balance_type_id = p_type
            and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_id = f.id order by e.id desc limit 1), false) = false
          order by f.created_at desc, f.id desc
        loop
          exit when v_delta <= 0;
          v_eff := v_rec.eff;
          if v_eff > 0 then
            v_reduce := least(v_eff, v_delta);
            v_new_amount := v_eff - v_reduce;
            insert into public.corrections(company_id, target_kind, target_id, original_amount, corrected_amount, reason, author_id)
              values(company, 'funding', v_rec.id, v_eff, v_new_amount, 'Admin edited report table', actor);
            v_delta := v_delta - v_reduce;
          end if;
        end loop;
      end if;
    end if;
  else
    select * into s from public.device_shifts where id = p_shift and company_id = company and cashier_id = p_person and business_date = p_date for update;
    if not found then raise exception 'Invalid shift'; end if;
    report_period := s.period;
    insert into public.device_shift_balances(company_id, shift_id, balance_type_id, opening_amount, opening_reason, actual_closing)
      values(company, s.id, p_type, p_opening, '', p_remaining)
      on conflict (shift_id, balance_type_id) do update set actual_closing = excluded.actual_closing;
    if p_sent is not null then
      select coalesce(sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'allocation' and c.target_id = a.id order by c.created_at desc, c.id desc limit 1), a.amount)), 0)
        into v_current
      from public.allocations a
      where a.company_id = company and a.device_shift_id = p_shift and a.balance_type_id = p_type
        and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_id = a.id order by e.id desc limit 1), false) = false;
      if p_sent > v_current then
        select a.created_by into v_sender from public.allocations a where a.company_id = company and a.device_shift_id = p_shift order by a.created_at desc, a.id desc limit 1;
        if v_sender is null then
          select p.id into v_sender from public.profiles p where p.company_id = company and p.role = 'confirmer' and p.active order by p.created_at asc limit 1;
        end if;
        v_sender := coalesce(v_sender, actor);
        insert into public.allocations(company_id, cashier_id, business_date, device_shift_id, balance_type_id, amount, created_by)
          values(company, p_person, p_date, p_shift, p_type, p_sent - v_current, v_sender) returning id into v_transfer_id;
        insert into public.transfer_responses(company_id, allocation_id, status, actor_id) values(company, v_transfer_id, 'recorded', actor);
      elsif p_sent < v_current then
        perform set_config('app.admin_report_edit', '1', true);
        v_delta := v_current - p_sent;
        for v_rec in
          select a.id, coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'allocation' and c.target_id = a.id order by c.created_at desc, c.id desc limit 1), a.amount) as eff
          from public.allocations a
          where a.company_id = company and a.device_shift_id = p_shift and a.balance_type_id = p_type
            and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_id = a.id order by e.id desc limit 1), false) = false
          order by a.created_at desc, a.id desc
        loop
          exit when v_delta <= 0;
          v_eff := v_rec.eff;
          if v_eff > 0 then
            v_reduce := least(v_eff, v_delta);
            v_new_amount := v_eff - v_reduce;
            insert into public.corrections(company_id, target_kind, target_id, original_amount, corrected_amount, reason, author_id)
              values(company, 'allocation', v_rec.id, v_eff, v_new_amount, 'Admin edited report table', actor);
            v_delta := v_delta - v_reduce;
          end if;
        end loop;
      end if;
    end if;
  end if;

  insert into public.staff_daily_money_reports(company_id, actor_id, shift_id, period, business_date, balance_type_id, opening, received, remaining, spent)
    values(company, p_person, p_shift, report_period, p_date, p_type, p_opening, p_received, p_remaining, p_spent) returning id into result;

  select full_name into editor_name from public.profiles where id = actor;
  select full_name into affected_name from public.profiles where id = p_person;
  insert into public.audit_events(company_id, actor_id, affected_actor_id, action, subject_id, details)
    values(company, actor, p_person, 'staff.money_reported', result,
      jsonb_strip_nulls(jsonb_build_object(
        'actor_name', editor_name,
        'affected_name', affected_name,
        'admin_edit', true,
        'business_date', p_date,
        'shift_id', p_shift,
        'period', report_period,
        'balance_type_id', p_type,
        'opening', p_opening::text,
        'sent', p_sent::text,
        'received', p_received::text,
        'spent', p_spent::text,
        'remaining', p_remaining::text
      )));
  return result;
end $$;
revoke all on function public.admin_edit_staff_report(date, text, uuid, uuid, uuid, numeric, numeric, numeric, numeric, numeric) from public, anon;
grant execute on function public.admin_edit_staff_report(date, text, uuid, uuid, uuid, numeric, numeric, numeric, numeric, numeric) to authenticated;

notify pgrst, 'reload schema';
commit;
