-- Allow any active company balance type in the current transfer, report, and shift flow.

create or replace function public.record_simple_funding(
  p_request uuid,
  p_confirmer uuid,
  p_date date,
  p_type uuid,
  p_amount numeric,
  p_before numeric,
  p_after numeric,
  p_period text default 'morning'
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid(); result uuid; previous public.funding_requests%rowtype;
  shift_period text := coalesce(nullif(trim(p_period), ''), 'morning');
  request_data jsonb := jsonb_build_object(
    'confirmer', p_confirmer, 'date', p_date, 'period', shift_period,
    'type', p_type, 'amount', p_amount, 'before', p_before, 'after', p_after
  );
begin
  if public.app_role() <> 'company_admin' or company is null or actor is null or p_request is null or p_date is null or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if shift_period not in ('morning', 'night') then
    raise exception 'Choose Morning or Night shift';
  end if;
  if p_amount is null or p_amount::text in ('NaN', 'Infinity', '-Infinity') or p_amount <= 0 or p_amount <> round(p_amount, 2) or p_amount >= 1000000000000000000
    or (p_before is not null and (p_before::text in ('NaN', 'Infinity', '-Infinity') or p_before < 0 or p_before <> round(p_before, 2) or p_before >= 1000000000000000000))
    or (p_after is not null and (p_after::text in ('NaN', 'Infinity', '-Infinity') or p_after < 0 or p_after <> round(p_after, 2) or p_after >= 1000000000000000000)) then
    raise exception 'Enter valid amounts';
  end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company and active) then
    raise exception 'Choose an active balance type';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text || p_request::text, 4));
  select * into previous from public.funding_requests where actor_id = actor and request_id = p_request;
  if found then
    if previous.company_id <> company or previous.payload is distinct from request_data then
      raise exception 'This submission was already used with different details';
    end if;
    return previous.funding_id;
  end if;
  insert into public.fundings(company_id, confirmer_id, balance_type_id, business_date, period, amount, created_by, recipient_before, recipient_after)
    values(company, p_confirmer, p_type, p_date, shift_period, p_amount, actor, p_before, p_after) returning id into result;
  insert into public.transfer_responses(company_id, funding_id, status, actor_id) values(company, result, 'recorded', actor);
  insert into public.funding_requests(company_id, actor_id, request_id, payload, funding_id) values(company, actor, p_request, request_data, result);
  return result;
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

create or replace function public.record_staff_daily_money(
  p_date date,
  p_shift uuid,
  p_type uuid,
  p_received numeric,
  p_remaining numeric,
  p_period text default 'morning'
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid(); role_name text := public.app_role();
  result uuid; s public.device_shifts%rowtype; report_period text := coalesce(nullif(trim(p_period), ''), 'morning');
begin
  if company is null or actor is null or p_date is null or role_name not in ('confirmer', 'cashier') or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if p_received is null or p_received::text in ('NaN', 'Infinity', '-Infinity') or p_received < 0 or p_received <> round(p_received, 2) or p_received >= 1000000000000000000
    or p_remaining is null or p_remaining::text in ('NaN', 'Infinity', '-Infinity') or p_remaining < 0 or p_remaining <> round(p_remaining, 2) or p_remaining >= 1000000000000000000
  then
    raise exception 'Enter valid amounts';
  end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company and (active or role_name = 'cashier')) then
    raise exception 'Choose an active balance type';
  end if;
  if role_name = 'confirmer' then
    if p_shift is not null then raise exception 'Invalid report'; end if;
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
  insert into public.staff_daily_money_reports(company_id, actor_id, shift_id, period, business_date, balance_type_id, received, remaining)
    values(company, actor, p_shift, report_period, p_date, p_type, p_received, p_remaining) returning id into result;
  perform public.device_audit(company, result, actor, 'staff.money_reported',
    jsonb_build_object('business_date', p_date, 'shift_id', p_shift, 'period', report_period, 'balance_type_id', p_type, 'received', p_received::text, 'remaining', p_remaining::text));
  return result;
end $$;

create or replace function public.start_cashier_shift_without_opening(p_assignment uuid, p_date date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare shift_id uuid; s public.device_shifts%rowtype; count_types integer;
begin
  if public.app_role() <> 'cashier' or auth.uid() is null or p_date is null then raise exception 'Invalid shift'; end if;
  shift_id := public.ensure_assigned_device_shift(p_assignment, p_date);
  select * into s from public.device_shifts where id = shift_id and cashier_id = auth.uid() and company_id = public.app_company_id() for update;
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

create or replace function public.start_simple_cashier_shift(p_assignment uuid,p_date date,p_balances jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare shift_id uuid; shift_row public.device_shifts%rowtype; item jsonb; type_id uuid; previous numeric; expected_count integer;
begin
  if public.app_role()<>'cashier' or auth.uid() is null or p_date is null or jsonb_typeof(p_balances) is distinct from 'array' then raise exception 'Invalid shift'; end if;
  shift_id := public.ensure_assigned_device_shift(p_assignment,p_date);
  select * into shift_row from public.device_shifts where id=shift_id and cashier_id=auth.uid() for update;
  if not found then raise exception 'Invalid shift'; end if;
  if shift_row.status='open' then
    if jsonb_array_length(p_balances)<>(select count(*) from public.device_shift_balances sb where sb.shift_id=shift_row.id)
      or exists(select 1 from jsonb_array_elements(p_balances) as entry where not exists(select 1 from public.device_shift_balances b where b.shift_id=shift_row.id and b.balance_type_id=(entry->>'balance_type_id')::uuid and b.opening_amount=(entry->>'amount')::numeric))
      or (select count(distinct entry->>'balance_type_id') from jsonb_array_elements(p_balances) as entry)<>jsonb_array_length(p_balances)
    then raise exception 'This shift was already started with different balances'; end if;
    return shift_id;
  end if;
  if shift_row.status <> 'assigned' or not public.app_entitled(shift_row.company_id) then raise exception 'Cannot open shift'; end if;
  select count(*) into expected_count from public.balance_types where company_id=shift_row.company_id and active;
  if expected_count=0 or jsonb_array_length(p_balances)<>expected_count
    or (select count(distinct entry->>'balance_type_id') from jsonb_array_elements(p_balances) as entry)<>expected_count
  then raise exception 'Enter every starting balance'; end if;
  for item in select value from jsonb_array_elements(p_balances) loop
    type_id := (item->>'balance_type_id')::uuid;
    if not exists(select 1 from public.balance_types where id=type_id and company_id=shift_row.company_id and active)
      or coalesce(item->>'amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$'
    then raise exception 'Enter valid starting balances'; end if;
    select b.actual_closing into previous from public.device_shift_balances b where b.shift_id=shift_row.previous_shift_id and b.balance_type_id=type_id;
    insert into public.device_shift_balances(company_id,shift_id,balance_type_id,previous_closing,opening_amount,opening_reason)
      values(shift_row.company_id,shift_row.id,type_id,previous,(item->>'amount')::numeric(20,2),'');
  end loop;
  update public.device_shifts set status='open',started_at=now() where id=shift_row.id;
  perform public.device_audit(shift_row.company_id,shift_row.id,shift_row.cashier_id,'device.opening_submitted',
    jsonb_build_object('business_date',shift_row.business_date,'period',shift_row.period,'previous_shift_id',shift_row.previous_shift_id));
  return shift_id;
end $$;

create or replace function public.finish_simple_cashier_shift(p_shift uuid)
returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; b public.device_shift_balances%rowtype; last_amount numeric;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() and cashier_id=auth.uid() for update;
  if not found or public.app_role()<>'cashier' or not public.app_entitled(s.company_id) then raise exception 'This shift is not available'; end if;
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

-- Make a newly activated type available to shifts that are already open.
create or replace function public.add_active_balance_type_to_open_shifts()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.active and (tg_op = 'INSERT' or not old.active) then
    insert into public.device_shift_balances(company_id, shift_id, balance_type_id, opening_amount, opening_reason)
    select s.company_id, s.id, new.id, null, ''
    from public.device_shifts s
    where s.company_id = new.company_id and s.status = 'open'
    on conflict (shift_id, balance_type_id) do nothing;
  end if;
  return new;
end $$;
drop trigger if exists add_active_balance_type_to_open_shifts on public.balance_types;
create trigger add_active_balance_type_to_open_shifts
after insert or update of active on public.balance_types
for each row execute function public.add_active_balance_type_to_open_shifts();

insert into public.device_shift_balances(company_id, shift_id, balance_type_id, opening_amount, opening_reason)
select s.company_id, s.id, t.id, null, ''
from public.device_shifts s
join public.balance_types t on t.company_id = s.company_id and t.active
where s.status = 'open'
on conflict (shift_id, balance_type_id) do nothing;

notify pgrst, 'reload schema';
