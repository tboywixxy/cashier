-- Assign a device's morning or night shift to a cashier until an admin changes it.
-- Keep dated device_shifts as immutable operational records for balances and reports.
begin;

create table public.device_shift_assignments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  device_id uuid not null,
  period text not null check (period in ('morning','night')),
  cashier_id uuid not null references public.profiles(id),
  assigned_by uuid not null references public.profiles(id),
  assigned_at timestamptz not null default now(),
  unique (company_id,device_id,period),
  foreign key (company_id,device_id) references public.devices(company_id,id)
);

-- Preserve the most recent cashier for each existing device/shift combination.
insert into public.device_shift_assignments(company_id,device_id,period,cashier_id,assigned_by,assigned_at)
select distinct on (company_id,device_id,period)
  company_id,device_id,period,cashier_id,assigned_by,assigned_at
from public.device_shifts
order by company_id,device_id,period,business_date desc,assigned_at desc,id desc;

alter table public.device_shift_assignments enable row level security;
create policy device_shift_assignments_read on public.device_shift_assignments
  for select to authenticated using (
    company_id=public.app_company_id() and
    (public.app_role() in ('company_admin','confirmer') or cashier_id=auth.uid())
  );
grant select on public.device_shift_assignments to authenticated;

-- The dated assignment RPC is superseded by a standing assignment.
revoke execute on function public.assign_device_shift(uuid,uuid,date,text,text) from authenticated;
revoke execute on function public.reassign_device_shift(uuid,uuid) from authenticated;

create function public.set_device_shift_assignment(p_device uuid,p_cashier uuid,p_period text) returns uuid
language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id(); assignment_id uuid; previous_cashier uuid;
begin
  if public.app_role()<>'company_admin' or not public.app_entitled(company)
    or p_period not in ('morning','night')
    or not exists(select 1 from public.devices where id=p_device and company_id=company and active)
    or not exists(select 1 from public.profiles where id=p_cashier and company_id=company and role='cashier' and active)
  then raise exception 'Invalid shift assignment'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_device::text || p_period,3));
  select cashier_id into previous_cashier from public.device_shift_assignments
    where company_id=company and device_id=p_device and period=p_period for update;
  insert into public.device_shift_assignments(company_id,device_id,period,cashier_id,assigned_by)
    values(company,p_device,p_period,p_cashier,auth.uid())
    on conflict (company_id,device_id,period) do update
      set cashier_id=excluded.cashier_id,assigned_by=excluded.assigned_by,assigned_at=now()
    returning id into assignment_id;
  perform public.device_audit(company,assignment_id,p_cashier,'device.shift_assigned',
    jsonb_build_object('device_id',p_device,'period',p_period,'previous_cashier_id',previous_cashier));
  return assignment_id;
end $$;
revoke all on function public.set_device_shift_assignment(uuid,uuid,text) from public;
grant execute on function public.set_device_shift_assignment(uuid,uuid,text) to authenticated;

-- Create a dated record when a cashier begins work or a confirmer sends a transfer.
-- Existing dated records remain linked to the cashier who worked that shift.
create function public.ensure_assigned_device_shift(p_assignment uuid,p_date date) returns uuid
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
    order by business_date desc,case period when 'night' then 1 else 0 end desc limit 1;
  if prior.id is not null and (p_date<prior.business_date or (p_date=prior.business_date and (prior.period='night' or a.period='morning')))
  then raise exception 'A later shift has already been recorded for this device'; end if;
  insert into public.device_shifts(company_id,device_id,cashier_id,business_date,period,assigned_by,previous_shift_id)
    values(a.company_id,a.device_id,a.cashier_id,p_date,a.period,a.assigned_by,prior.id) returning id into result;
  perform public.device_audit(a.company_id,result,a.cashier_id,'device.shift_started',
    jsonb_build_object('device_id',a.device_id,'business_date',p_date,'period',a.period,'assignment_id',a.id,'previous_shift_id',prior.id));
  return result;
end $$;
revoke all on function public.ensure_assigned_device_shift(uuid,date) from public;
grant execute on function public.ensure_assigned_device_shift(uuid,date) to authenticated;

create function public.record_assigned_allocation(p_assignment uuid,p_date date,p_sent_local timestamp without time zone,p_type uuid,p_amount numeric,p_reference text,p_notes text) returns uuid
language plpgsql security definer set search_path='' as $$
declare shift_id uuid; s public.device_shifts%rowtype; result uuid;
begin
  if public.app_role()<>'confirmer' then raise exception 'Not allowed'; end if;
  shift_id := public.ensure_assigned_device_shift(p_assignment,p_date);
  select * into s from public.device_shifts where id=shift_id;
  if s.status not in ('assigned','handover_review','open') then raise exception 'This shift is closed to allocations'; end if;
  insert into public.allocations(company_id,cashier_id,business_date,device_shift_id,sent_local,balance_type_id,amount,reference,notes,created_by)
    values(s.company_id,s.cashier_id,p_date,shift_id,p_sent_local,p_type,p_amount,coalesce(p_reference,''),coalesce(p_notes,''),auth.uid()) returning id into result;
  return result;
end $$;
revoke all on function public.record_assigned_allocation(uuid,date,timestamp without time zone,uuid,numeric,text,text) from public;
grant execute on function public.record_assigned_allocation(uuid,date,timestamp without time zone,uuid,numeric,text,text) to authenticated;

commit;
