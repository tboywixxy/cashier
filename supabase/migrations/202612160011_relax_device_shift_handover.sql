-- A dated shift can start even when another date was skipped or is awaiting review.
-- Keep earlier shift links and balance snapshots as references, not prerequisites.
begin;

drop index if exists public.device_one_active_shift;
drop index if exists public.device_shift_one_successor;

-- Opening balances already entered remain usable without another approval step.
update public.device_shifts set status='open' where status='handover_review';

create or replace function public.ensure_assigned_device_shift(p_assignment uuid,p_date date) returns uuid
language plpgsql security definer set search_path='' as $$
declare a public.device_shift_assignments%rowtype; prior public.device_shifts%rowtype; existing public.device_shifts%rowtype; result uuid;
begin
  select * into a from public.device_shift_assignments where id=p_assignment and company_id=public.app_company_id();
  if not found or p_date is null or not public.app_entitled(a.company_id)
    or not exists(select 1 from public.devices where id=a.device_id and company_id=a.company_id and active)
    or not exists(select 1 from public.profiles where id=a.cashier_id and company_id=a.company_id and role='cashier' and active)
    or not (public.app_role()='confirmer' or (public.app_role()='cashier' and a.cashier_id=auth.uid()))
  then raise exception 'Invalid shift assignment'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(a.device_id::text,1));
  select * into existing from public.device_shifts where company_id=a.company_id and device_id=a.device_id
    and business_date=p_date and period=a.period;
  if existing.id is not null then
    if existing.cashier_id<>a.cashier_id then raise exception 'This date already has a shift for another cashier'; end if;
    return existing.id;
  end if;
  select * into prior from public.device_shifts where company_id=a.company_id and device_id=a.device_id
    and (business_date<p_date or (business_date=p_date and period='morning' and a.period='night'))
    order by business_date desc,case period when 'night' then 1 else 0 end desc limit 1;
  insert into public.device_shifts(company_id,device_id,cashier_id,business_date,period,assigned_by,previous_shift_id)
    values(a.company_id,a.device_id,a.cashier_id,p_date,a.period,a.assigned_by,prior.id) returning id into result;
  perform public.device_audit(a.company_id,result,a.cashier_id,'device.shift_started',
    jsonb_build_object('device_id',a.device_id,'business_date',p_date,'period',a.period,'assignment_id',a.id,'previous_shift_id',prior.id));
  return result;
end $$;

create or replace function public.device_handover(p_shift uuid) returns table(balance_type_id uuid,previous_closing text)
language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id();
  if not found or (s.cashier_id<>auth.uid() and public.app_role()<>'company_admin') then raise exception 'Not allowed'; end if;
  return query select b.balance_type_id,b.actual_closing::text
    from public.device_shift_balances b where b.shift_id=s.previous_shift_id;
end $$;

create or replace function public.open_device_shift(p_shift uuid,p_balances jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; item jsonb; t uuid; entered numeric(20,2); previous numeric(20,2); explanation text; expected_count int;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or s.cashier_id<>auth.uid() or public.app_role()<>'cashier' or s.status<>'assigned' or not public.app_entitled(s.company_id) then raise exception 'Cannot open shift'; end if;
  if jsonb_typeof(p_balances)<>'array' then raise exception 'Enter opening balances'; end if;
  select count(*) into expected_count from public.balance_types where company_id=s.company_id and active;
  if expected_count=0 or jsonb_array_length(p_balances)<>expected_count then raise exception 'Enter every opening balance'; end if;
  for item in select value from jsonb_array_elements(p_balances) loop
    t := (item->>'balance_type_id')::uuid;
    if not exists(select 1 from public.balance_types where id=t and company_id=s.company_id and active)
      or coalesce(item->>'amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$'
    then raise exception 'Invalid opening balance'; end if;
    entered := (item->>'amount')::numeric(20,2);
    explanation := trim(coalesce(item->>'reason',''));
    select actual_closing into previous from public.device_shift_balances where shift_id=s.previous_shift_id and balance_type_id=t;
    insert into public.device_shift_balances(company_id,shift_id,balance_type_id,previous_closing,opening_amount,opening_reason)
      values(s.company_id,s.id,t,previous,entered,explanation);
  end loop;
  update public.device_shifts set status='open',started_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.opening_submitted',
    jsonb_build_object('business_date',s.business_date,'period',s.period,'previous_shift_id',s.previous_shift_id));
end $$;

commit;
