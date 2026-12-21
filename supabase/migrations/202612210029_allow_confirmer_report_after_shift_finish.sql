-- Allow confirmers to report amounts sent to a cashier even after the cashier has finished their shift.
begin;

create or replace function public.validate_allocation_shift() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s public.device_shifts%rowtype;
begin
  if new.device_shift_id is null then raise exception 'Choose an assigned device shift'; end if;
  select * into s from public.device_shifts where id = new.device_shift_id and company_id = new.company_id for update;
  if not found or s.cashier_id <> new.cashier_id or s.business_date <> new.business_date
    or s.status not in ('assigned', 'handover_review', 'open', 'finished')
  then
    raise exception 'Invalid allocation shift';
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
  if p_amount is null or p_amount::text in ('NaN', 'Infinity', '-Infinity') or p_amount <= 0 or p_amount <> round(p_amount, 2) or p_amount >= 1000000000000000000
    or (p_before is not null and (p_before::text in ('NaN', 'Infinity', '-Infinity') or p_before < 0 or p_before <> round(p_before, 2) or p_before >= 1000000000000000000))
    or (p_after is not null and (p_after::text in ('NaN', 'Infinity', '-Infinity') or p_after < 0 or p_after <> round(p_after, 2) or p_after >= 1000000000000000000)) then raise exception 'Enter valid amounts'; end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company and active and lower(trim(name)) in ('naira', 'voda', 'mtn')) then raise exception 'Choose Naira, Voda or MTN'; end if;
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

notify pgrst, 'reload schema';
commit;
