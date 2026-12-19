-- Exclusions affect reconciliation views only. Operational ledgers remain intact.
begin;

-- Legacy differences cannot be re-confirmed through the current receipt flow.
-- Stop rather than silently strand an existing active shift after deployment.
do $$
begin
  if exists (
    select 1 from public.acknowledgements k
    join public.allocations a on a.id=k.allocation_id
    join public.device_shifts s on s.id=a.device_shift_id
    where k.status='difference' and s.status in ('assigned','handover_review','open','closing_review')
  ) then
    raise exception 'Active shifts have legacy receipt differences; resolve the migration plan before deployment';
  end if;
end $$;

create or replace function public.submit_device_shift(p_shift uuid,p_lines jsonb,p_notes text default '') returns uuid
language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; b public.device_shift_balances%rowtype;
  item jsonb; type_id uuid; type_name text; report_id uuid; expected_count int;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or s.cashier_id<>auth.uid() or public.app_role()<>'cashier'
    or s.status<>'open' or not public.app_entitled(s.company_id)
  then raise exception 'This device shift is not open for submission'; end if;
  if exists(select 1 from public.device_shift_reports where shift_id=s.id)
  then raise exception 'This shift already has a report; submit its closing balances'; end if;
  select count(*) into expected_count from public.device_shift_balances where shift_id=s.id;
  if p_lines is null or jsonb_typeof(p_lines)<>'array' or expected_count=0 or jsonb_array_length(p_lines)<>expected_count
  then raise exception 'Enter a reported amount and closing balance for every balance type'; end if;

  insert into public.device_shift_reports(company_id,shift_id,submitted_by,notes)
    values(s.company_id,s.id,auth.uid(),coalesce(p_notes,'')) returning id into report_id;
  for item in select value from jsonb_array_elements(p_lines) loop
    type_id := (item->>'balance_type_id')::uuid;
    select * into b from public.device_shift_balances
      where shift_id=s.id and balance_type_id=type_id for update;
    if not found or b.actual_closing is not null
      or coalesce(item->>'reported_amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$'
      or coalesce(item->>'closing_amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$'
    then raise exception 'Enter valid reported and closing amounts for each balance type'; end if;
    select name into type_name from public.balance_types where id=type_id and company_id=s.company_id;
    insert into public.device_shift_report_lines(company_id,report_id,balance_type_id,label,amount)
      values(s.company_id,report_id,type_id,type_name,(item->>'reported_amount')::numeric(20,2));
    update public.device_shift_balances
      set actual_closing=(item->>'closing_amount')::numeric(20,2)
      where id=b.id;
  end loop;
  update public.device_shifts set status='closing_review',ended_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.report_submitted',jsonb_build_object('report_id',report_id));
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.closing_submitted',
    jsonb_build_object('business_date',s.business_date,'period',s.period));
  return report_id;
end $$;

-- A closing comparison must not be approved while an allocation can still
-- become a newly confirmed receipt. Historical acknowledgements are immutable.
create function public.guard_shift_pending_receipts() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status in ('closing_review','closed') and new.status is distinct from old.status and exists (
    select 1 from public.allocations a where a.device_shift_id=new.id
      and not exists(select 1 from public.acknowledgements k where k.allocation_id=a.id and k.status='received')
      and (exists(select 1 from public.acknowledgements k where k.allocation_id=a.id and k.status='difference')
        or coalesce((select r.status from public.transfer_responses r where r.allocation_id=a.id order by r.created_at desc,r.id desc limit 1),'pending')<>'confirmed')
  ) then raise exception 'Resolve all pending or disputed transfers before closing or approving this shift'; end if;
  return new;
end $$;
create trigger guard_shift_pending_receipts before update of status on public.device_shifts
  for each row execute function public.guard_shift_pending_receipts();

create table public.reconciliation_exclusion_events (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies(id),
  target_kind text not null check (target_kind in ('funding','allocation')),
  target_id uuid not null,
  excluded boolean not null,
  reason text not null check (length(trim(reason)) between 1 and 500),
  actor_id uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
create index reconciliation_exclusion_lookup on public.reconciliation_exclusion_events(company_id,target_kind,target_id,id desc);
alter table public.reconciliation_exclusion_events enable row level security;
create policy reconciliation_exclusion_admin_read on public.reconciliation_exclusion_events for select to authenticated
  using (company_id=public.app_company_id() and public.app_role()='company_admin');
grant select on public.reconciliation_exclusion_events to authenticated;
create trigger reconciliation_exclusion_immutable before update or delete on public.reconciliation_exclusion_events
  for each row execute function public.reject_financial_mutation();

create function public.set_reconciliation_exclusion(p_kind text,p_id uuid,p_excluded boolean,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id(); previous boolean;
begin
  if company is null or public.app_role()<>'company_admin' or not public.app_entitled(company)
    or p_excluded is null or length(trim(coalesce(p_reason,''))) not between 1 and 500 then
    raise exception 'An admin and a reason are required';
  end if;
  if p_kind='funding' then
    perform 1 from public.fundings where id=p_id and company_id=company for update;
  elsif p_kind='allocation' then
    perform 1 from public.allocations where id=p_id and company_id=company for update;
  else raise exception 'Invalid transfer type'; end if;
  if not found then raise exception 'Transfer not found'; end if;
  select e.excluded into previous from public.reconciliation_exclusion_events e
    where e.company_id=company and e.target_kind=p_kind and e.target_id=p_id order by e.id desc limit 1;
  if coalesce(previous,false)=p_excluded then raise exception 'Transfer already has this reconciliation status'; end if;
  insert into public.reconciliation_exclusion_events(company_id,target_kind,target_id,excluded,reason,actor_id)
    values(company,p_kind,p_id,p_excluded,trim(p_reason),auth.uid());
  perform public.device_audit(company,p_id,auth.uid(),'reconciliation.exclusion_changed',
    jsonb_build_object('kind',p_kind,'excluded',p_excluded,'reason',trim(p_reason)));
end $$;
revoke all on function public.set_reconciliation_exclusion(text,uuid,boolean,text) from public;
grant execute on function public.set_reconciliation_exclusion(text,uuid,boolean,text) to authenticated;


-- This view excludes marked transfers; confirmer_available remains the operational balance.
create function public.reconciliation_confirmer_balances(p_date date)
returns table(confirmer_id uuid,balance_type_id uuid,opening text,received text,allocated text,available text)
language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role()<>'company_admin' or company is null or p_date is null then raise exception 'Not allowed'; end if;
  return query
  with receipts as (
    select r.created_by as owner_id,r.balance_type_id,r.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='receipt' and c.target_id=r.id order by c.created_at desc,c.id desc limit 1),r.amount) as amount
    from public.receipts r where r.company_id=company and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id=company and e.target_kind='funding' and e.target_id=r.funding_id order by e.id desc limit 1),false)=false
    union all
    select f.confirmer_id,f.balance_type_id,f.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='funding' and c.target_id=f.id order by c.created_at desc,c.id desc limit 1),f.amount)
    from public.fundings f where f.company_id=company and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id=company and e.target_kind='funding' and e.target_id=f.id order by e.id desc limit 1),false)=false and not exists(select 1 from public.receipts r where r.funding_id=f.id)
      and (select tr.status from public.transfer_responses tr where tr.funding_id=f.id order by tr.created_at desc,tr.id desc limit 1)='confirmed'
  ), allocations as (
    select a.created_by as owner_id,a.balance_type_id,a.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount) as amount
    from public.allocations a where a.company_id=company and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id=company and e.target_kind='allocation' and e.target_id=a.id order by e.id desc limit 1),false)=false
  ), amounts as (
    select p.id as owner_id,t.id as type_id,
      coalesce((select ic.corrected_amount from public.confirmer_initial_corrections ic where ic.initial_id=i.id order by ic.created_at desc,ic.id desc limit 1),i.amount) as initial,
      coalesce((select sum(r.amount) from receipts r where r.owner_id=p.id and r.balance_type_id=t.id and r.business_date<p_date),0) as before_received,
      coalesce((select sum(a.amount) from allocations a where a.owner_id=p.id and a.balance_type_id=t.id and a.business_date<p_date),0) as before_allocated,
      coalesce((select sum(r.amount) from receipts r where r.owner_id=p.id and r.balance_type_id=t.id and r.business_date=p_date),0) as day_received,
      coalesce((select sum(a.amount) from allocations a where a.owner_id=p.id and a.balance_type_id=t.id and a.business_date=p_date),0) as day_allocated
    from public.profiles p cross join public.balance_types t
    left join public.confirmer_initial_balances i on i.company_id=company and i.confirmer_id=p.id and i.balance_type_id=t.id
    where p.company_id=company and p.role='confirmer' and t.company_id=company
  )
  select x.owner_id,x.type_id,
    case when x.initial is null then null else (x.initial+x.before_received-x.before_allocated)::text end,
    x.day_received::text,x.day_allocated::text,
    case when x.initial is null then null else (x.initial+x.before_received-x.before_allocated+x.day_received-x.day_allocated)::text end
  from amounts x;
end $$;
revoke all on function public.reconciliation_confirmer_balances(date) from public;
grant execute on function public.reconciliation_confirmer_balances(date) to authenticated;
commit;
