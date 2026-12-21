-- Allow unassigned (open) device shifts so any cashier can pick their device & shift on the day,
-- and confirmers can record money sent to any device before a cashier claims it.
begin;

alter table public.device_shifts alter column cashier_id drop not null;
alter table public.allocations alter column cashier_id drop not null;

-- Update validate_operational_row to allow allocations with cashier_id = null (unclaimed device shift).
create or replace function public.validate_operational_row() returns trigger language plpgsql security definer set search_path = '' as $$
declare p record; f record; a record; r record;
begin
  if tg_table_name = 'fundings' then
    if not exists(select 1 from public.balance_types where id=new.balance_type_id and company_id=new.company_id and active) then raise exception 'Inactive balance type'; end if;
    select company_id, role, active into p from public.profiles where id = new.confirmer_id;
    if p.company_id is distinct from new.company_id or p.role <> 'confirmer' or not p.active then raise exception 'Invalid confirmer'; end if;
  elsif tg_table_name = 'receipts' then
    select company_id, confirmer_id, balance_type_id into f from public.fundings where id = new.funding_id;
    if f.company_id is distinct from new.company_id or f.confirmer_id is distinct from new.created_by or f.balance_type_id is distinct from new.balance_type_id then raise exception 'Receipt must match assigned funding and balance type'; end if;
  elsif tg_table_name = 'allocations' then
    if not exists(select 1 from public.balance_types where id=new.balance_type_id and company_id=new.company_id and active) then raise exception 'Inactive balance type'; end if;
    if new.cashier_id is not null then
      select company_id, role, active into p from public.profiles where id = new.cashier_id;
      if p.company_id is distinct from new.company_id or p.role <> 'cashier' or not p.active then raise exception 'Invalid cashier'; end if;
    end if;
  elsif tg_table_name = 'acknowledgements' then
    select company_id, cashier_id into a from public.allocations where id = new.allocation_id;
    if a.company_id is distinct from new.company_id or a.cashier_id is distinct from new.cashier_id then raise exception 'Allocation does not belong to cashier'; end if;
  elsif tg_table_name = 'daily_reports' then
    select company_id, role, active into p from public.profiles where id = new.cashier_id;
    if p.company_id is distinct from new.company_id or p.role <> 'cashier' or not p.active then raise exception 'Invalid report cashier'; end if;
  elsif tg_table_name = 'report_lines' then
    select company_id into r from public.daily_reports where id = new.report_id;
    if r.company_id is distinct from new.company_id then raise exception 'Report line company mismatch'; end if;
  end if;
  if tg_table_name in ('fundings','receipts','allocations','acknowledgements') then new.created_at := now(); end if;
  if tg_table_name = 'daily_reports' then new.submitted_at := now(); end if;
  return new;
end $$;

-- Update validate_allocation_shift to allow null cashier_id when shift is unclaimed, and allow finished shifts.
create or replace function public.validate_allocation_shift() returns trigger language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype;
begin
  if new.device_shift_id is null then raise exception 'Choose an assigned device shift'; end if;
  select * into s from public.device_shifts where id=new.device_shift_id and company_id=new.company_id for update;
  if not found or s.cashier_id is distinct from new.cashier_id or s.business_date<>new.business_date or s.status not in ('assigned','handover_review','open','finished') then
    raise exception 'Invalid allocation shift';
  end if;
  return new;
end $$;

-- Allow cashiers to read allocations on shifts they claimed (even if recorded before they claimed it).
drop policy if exists allocation_read on public.allocations;
create policy allocation_read on public.allocations for select to authenticated using (
  company_id = public.app_company_id()
  and (
    public.app_role() = 'company_admin'
    or created_by = auth.uid()
    or cashier_id = auth.uid()
    or exists (
      select 1 from public.device_shifts s
      where s.id = device_shift_id and s.cashier_id = auth.uid()
    )
  )
);

-- Update cashier_transfer_totals to attribute unclaimed allocations once a cashier claims the shift.
drop function if exists public.cashier_transfer_totals(date);
create or replace function public.cashier_transfer_totals(p_date date)
returns table(confirmer_id uuid, cashier_id uuid, period text, device_id uuid, balance_type_id uuid, amount text)
language plpgsql stable security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); role_name text := public.app_role();
begin
  if company is null or p_date is null or role_name not in ('company_admin', 'confirmer') then raise exception 'Not allowed'; end if;
  return query
  select
    a.created_by,
    coalesce(s.cashier_id, a.cashier_id) as cashier_id,
    coalesce(s.period, 'morning') as period,
    s.device_id,
    a.balance_type_id,
    sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'allocation' and c.target_id = a.id order by c.created_at desc, c.id desc limit 1), a.amount))::text
  from public.allocations a
  left join public.device_shifts s on s.id = a.device_shift_id
  where a.company_id = company and a.business_date = p_date
    and (role_name = 'company_admin' or a.created_by = auth.uid())
  group by a.created_by, coalesce(s.cashier_id, a.cashier_id), coalesce(s.period, 'morning'), s.device_id, a.balance_type_id;
end $$;
revoke all on function public.cashier_transfer_totals(date) from public, anon;
grant execute on function public.cashier_transfer_totals(date) to authenticated;

-- Helper: ensure a device_shifts row exists for (company, device, date, period), even with cashier_id = null.
create or replace function public.ensure_open_device_shift(p_device uuid, p_period text, p_date date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid();
  existing public.device_shifts%rowtype; prior public.device_shifts%rowtype; result uuid;
begin
  if company is null or actor is null or p_device is null or p_date is null or p_period not in ('morning', 'night') or not public.app_entitled(company) then
    raise exception 'Invalid shift';
  end if;
  if not exists(select 1 from public.devices where id = p_device and company_id = company and active) then
    raise exception 'Choose an active device';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_device::text || p_date::text || p_period, 6));
  select * into existing from public.device_shifts where device_id = p_device and business_date = p_date and period = p_period for update;
  if found then return existing.id; end if;
  select * into prior from public.device_shifts
    where device_id = p_device and (business_date < p_date or (business_date = p_date and p_period = 'night' and period = 'morning'))
    order by business_date desc, case period when 'night' then 2 else 1 end desc limit 1;
  insert into public.device_shifts(company_id, device_id, cashier_id, business_date, period, status, assigned_by, previous_shift_id)
    values(company, p_device, null, p_date, p_period, 'assigned', actor, prior.id)
    returning id into result;
  return result;
end $$;
revoke all on function public.ensure_open_device_shift(uuid, text, date) from public, anon;
grant execute on function public.ensure_open_device_shift(uuid, text, date) to authenticated;

-- Confirmer records money sent to any active device & shift (no pre-assignment required).
create or replace function public.record_device_allocation(
  p_request uuid,
  p_device uuid,
  p_period text,
  p_date date,
  p_type uuid,
  p_amount numeric
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid(); shift_id uuid; shift_row public.device_shifts%rowtype;
  result uuid; previous public.allocation_requests%rowtype;
  request_data jsonb := jsonb_build_object('device', p_device, 'period', p_period, 'date', p_date, 'type', p_type, 'amount', p_amount);
begin
  if public.app_role() <> 'confirmer' or company is null or actor is null or p_request is null or p_date is null or p_period not in ('morning', 'night') or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if p_date <> public.company_business_today(company) then
    raise exception 'Only today''s records can be edited. Ask your admin to change another date.';
  end if;
  if p_amount is null or p_amount::text in ('NaN', 'Infinity', '-Infinity') or p_amount <= 0 or p_amount <> round(p_amount, 2) or p_amount >= 1000000000000000000 then
    raise exception 'Enter valid amounts';
  end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company and active) then
    raise exception 'Choose an active balance type';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text || p_request::text, 3));
  select * into previous from public.allocation_requests where actor_id = actor and request_id = p_request;
  if found then
    if previous.company_id <> company or previous.payload is distinct from request_data then raise exception 'This submission was already used with different details'; end if;
    return previous.allocation_id;
  end if;
  shift_id := public.ensure_open_device_shift(p_device, p_period, p_date);
  select * into shift_row from public.device_shifts where id = shift_id;
  if shift_row.status not in ('assigned', 'handover_review', 'open', 'finished') then raise exception 'This shift is closed to allocations'; end if;
  insert into public.allocations(company_id, cashier_id, business_date, device_shift_id, balance_type_id, amount, created_by)
    values(shift_row.company_id, shift_row.cashier_id, p_date, shift_id, p_type, p_amount, actor) returning id into result;
  insert into public.transfer_responses(company_id, allocation_id, status, actor_id) values(company, result, 'recorded', actor);
  insert into public.allocation_requests(company_id, actor_id, request_id, payload, allocation_id) values(company, actor, p_request, request_data, result);
  return result;
end $$;
revoke all on function public.record_device_allocation(uuid, uuid, text, date, uuid, numeric) from public, anon;
grant execute on function public.record_device_allocation(uuid, uuid, text, date, uuid, numeric) to authenticated;

-- Cashier picks any active device + shift for today and starts/claims it.
create or replace function public.start_open_cashier_shift(p_device uuid, p_period text, p_date date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_shift_id uuid; s public.device_shifts%rowtype; count_types integer; company uuid := public.app_company_id();
begin
  if public.app_role() <> 'cashier' or auth.uid() is null or company is null or p_date is null or p_period not in ('morning', 'night') then
    raise exception 'Invalid shift';
  end if;
  if p_date <> public.company_business_today(company) then
    raise exception 'Only today''s shift can be started. Ask your admin to change another date.';
  end if;
  v_shift_id := public.ensure_open_device_shift(p_device, p_period, p_date);
  select * into s from public.device_shifts where id = v_shift_id and company_id = company for update;
  if not found or not public.app_entitled(s.company_id) then raise exception 'Cannot start shift'; end if;
  if s.cashier_id is not null and s.cashier_id <> auth.uid() then
    raise exception 'This device shift has already been claimed by another cashier';
  end if;
  if s.status = 'open' and s.cashier_id = auth.uid() then return v_shift_id; end if;
  if s.status not in ('assigned', 'open') then raise exception 'Cannot start shift'; end if;
  select count(*) into count_types from public.balance_types where company_id = s.company_id and active;
  if count_types = 0 then raise exception 'No money types are available'; end if;
  insert into public.device_shift_balances(company_id, shift_id, balance_type_id, opening_amount, opening_reason)
    select s.company_id, s.id, t.id, null, '' from public.balance_types t
    where t.company_id = s.company_id and t.active
    on conflict (shift_id, balance_type_id) do nothing;
  update public.device_shifts set cashier_id = auth.uid(), status = 'open', started_at = coalesce(started_at, now()) where id = s.id;
  perform public.device_audit(s.company_id, s.id, auth.uid(), 'device.shift_opened', jsonb_build_object('business_date', s.business_date, 'period', s.period));
  return v_shift_id;
end $$;
revoke all on function public.start_open_cashier_shift(uuid, text, date) from public, anon;
grant execute on function public.start_open_cashier_shift(uuid, text, date) to authenticated;

notify pgrst, 'reload schema';
commit;
