-- Keep a handover chain for each device, even when a scheduled shift is skipped.
begin;
alter table public.device_shifts
  add column previous_shift_id uuid references public.device_shifts(id),
  add column sequence_reason text not null default '';
create unique index device_shift_one_successor on public.device_shifts(previous_shift_id) where previous_shift_id is not null;

-- Link existing shifts in their recorded order. Historical gaps remain unexplained.
with ordered as (
  select id, lag(id) over (partition by company_id, device_id order by business_date, case period when 'morning' then 0 else 1 end) as predecessor
  from public.device_shifts
)
update public.device_shifts s set previous_shift_id=ordered.predecessor
from ordered where ordered.id=s.id and ordered.predecessor is not null;

drop function public.assign_device_shift(uuid,uuid,date,text);
create function public.assign_device_shift(p_device uuid,p_cashier uuid,p_date date,p_period text,p_reason text) returns uuid
language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id(); result uuid; previous public.device_shifts%rowtype; expected_date date; expected_period text; reason_text text := trim(coalesce(p_reason,''));
begin
  if public.app_role()<>'company_admin' or not public.app_entitled(company) then raise exception 'Not allowed'; end if;
  if p_date is null or p_period not in ('morning','night') or not exists(select 1 from public.devices where id=p_device and company_id=company and active) or not exists(select 1 from public.profiles where id=p_cashier and company_id=company and role='cashier' and active) then raise exception 'Invalid shift assignment'; end if;
  if length(reason_text)>500 then raise exception 'Shift sequence reason is too long'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_device::text,1));
  select * into previous from public.device_shifts where company_id=company and device_id=p_device
    order by business_date desc,case period when 'night' then 1 else 0 end desc limit 1;
  if previous.id is not null then
    if p_date<previous.business_date or (p_date=previous.business_date and (previous.period='night' or p_period='morning')) then
      raise exception 'Assign this device shifts in chronological order';
    end if;
    expected_date := case when previous.period='morning' then previous.business_date else previous.business_date+1 end;
    expected_period := case when previous.period='morning' then 'night' else 'morning' end;
    if (p_date<>expected_date or p_period<>expected_period) and reason_text='' then
      raise exception 'Explain why the expected % shift on % was skipped',expected_period,expected_date;
    end if;
  end if;
  insert into public.device_shifts(company_id,device_id,cashier_id,business_date,period,assigned_by,previous_shift_id,sequence_reason)
  values(company,p_device,p_cashier,p_date,p_period,auth.uid(),previous.id,reason_text) returning id into result;
  perform public.device_audit(company,result,p_cashier,'device.shift_assigned',jsonb_build_object('business_date',p_date,'period',p_period,'device_id',p_device,'previous_shift_id',previous.id,'sequence_reason',reason_text));
  return result;
end $$;
revoke all on function public.assign_device_shift(uuid,uuid,date,text,text) from public;
grant execute on function public.assign_device_shift(uuid,uuid,date,text,text) to authenticated;

create or replace function public.device_handover(p_shift uuid) returns table(balance_type_id uuid,previous_closing text)
language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; prior_status text;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id();
  if not found or (s.cashier_id<>auth.uid() and public.app_role()<>'company_admin') then raise exception 'Not allowed'; end if;
  if s.previous_shift_id is not null then
    select status into prior_status from public.device_shifts where id=s.previous_shift_id;
    if prior_status is distinct from 'closed' then raise exception 'Previous shift must be reviewed and closed'; end if;
  end if;
  return query select b.balance_type_id,b.actual_closing::text
    from public.device_shift_balances b where b.shift_id=s.previous_shift_id;
end $$;

create or replace function public.open_device_shift(p_shift uuid,p_balances jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; prior public.device_shifts%rowtype; item jsonb; t uuid; entered numeric(20,2); previous numeric(20,2); explanation text; expected_count int;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or s.cashier_id<>auth.uid() or public.app_role()<>'cashier' or s.status<>'assigned' or not public.app_entitled(s.company_id) then raise exception 'Cannot open shift'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(s.device_id::text,1));
  if s.previous_shift_id is not null then
    select * into prior from public.device_shifts where id=s.previous_shift_id and company_id=s.company_id and device_id=s.device_id for update;
    if not found or prior.status<>'closed' then raise exception 'Previous shift must be reviewed and closed'; end if;
  end if;
  if exists(select 1 from public.device_shifts where device_id=s.device_id and id<>s.id and status in ('handover_review','open','closing_review')) then raise exception 'Another shift is active'; end if;
  if jsonb_typeof(p_balances)<>'array' then raise exception 'Enter opening balances'; end if;
  select count(*) into expected_count from public.balance_types where company_id=s.company_id and active;
  if expected_count=0 or jsonb_array_length(p_balances)<>expected_count then raise exception 'Enter every opening balance'; end if;
  for item in select value from jsonb_array_elements(p_balances) loop
    t := (item->>'balance_type_id')::uuid;
    if not exists(select 1 from public.balance_types where id=t and company_id=s.company_id and active) or coalesce(item->>'amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$' then raise exception 'Invalid opening balance'; end if;
    entered := (item->>'amount')::numeric(20,2); explanation := trim(coalesce(item->>'reason',''));
    previous := null;
    if prior.id is not null then select actual_closing into previous from public.device_shift_balances where shift_id=prior.id and balance_type_id=t; end if;
    if (previous is null or previous<>entered) and explanation='' then raise exception 'Explain missing or different handover'; end if;
    insert into public.device_shift_balances(company_id,shift_id,balance_type_id,previous_closing,opening_amount,opening_reason)
    values(s.company_id,s.id,t,previous,entered,explanation);
  end loop;
  update public.device_shifts set status=case when exists(select 1 from public.device_shift_balances where shift_id=s.id and (previous_closing is null or previous_closing<>opening_amount)) then 'handover_review' else 'open' end,started_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.opening_submitted',jsonb_build_object('business_date',s.business_date,'period',s.period,'previous_shift_id',s.previous_shift_id));
end $$;
commit;
