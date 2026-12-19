-- Dated allocation limits and retry-safe allocation creation. No historical rows are changed.
begin;

-- The dated ledger uses the same effective corrections and confirmed-receipt rules
-- as admin_confirmer_balances. Only the owner-facing wrapper is granted to clients.
create function public.confirmer_dated_limits_internal(p_company uuid, p_confirmer uuid, p_type uuid, p_date date)
returns table(on_date numeric, safe_available numeric, current_available numeric)
language sql volatile security definer set search_path='' as $$
  with initial as (
    select coalesce((select c.corrected_amount from public.confirmer_initial_corrections c
      where c.initial_id=i.id order by c.created_at desc,c.id desc limit 1),i.amount) as amount
    from public.confirmer_initial_balances i
    where i.company_id=p_company and i.confirmer_id=p_confirmer and i.balance_type_id=p_type
  ), events as (
    select r.business_date, coalesce((select c.corrected_amount from public.corrections c
      where c.target_kind='receipt' and c.target_id=r.id order by c.created_at desc,c.id desc limit 1),r.amount) as delta
    from public.receipts r where r.company_id=p_company and r.created_by=p_confirmer and r.balance_type_id=p_type
    union all
    select f.business_date, coalesce((select c.corrected_amount from public.corrections c
      where c.target_kind='funding' and c.target_id=f.id order by c.created_at desc,c.id desc limit 1),f.amount)
    from public.fundings f where f.company_id=p_company and f.confirmer_id=p_confirmer and f.balance_type_id=p_type
      and not exists(select 1 from public.receipts r where r.funding_id=f.id)
      and (select t.status from public.transfer_responses t where t.funding_id=f.id order by t.created_at desc,t.id desc limit 1)='confirmed'
    union all
    select a.business_date, -coalesce((select c.corrected_amount from public.corrections c
      where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount)
    from public.allocations a where a.company_id=p_company and a.created_by=p_confirmer and a.balance_type_id=p_type
  ), daily as (
    select business_date, sum(delta) as delta from events group by business_date
    union all select p_date, 0::numeric
  ), grouped as (
    select business_date,sum(delta) as delta from daily group by business_date
  ), balances as (
    select business_date, i.amount + sum(g.delta) over (order by business_date rows unbounded preceding) as balance
    from grouped g cross join initial i
  )
  select (select b.balance from balances b where b.business_date=p_date),
         (select min(b.balance) from balances b where b.business_date>=p_date),
         (select b.balance from balances b order by b.business_date desc limit 1)
$$;
revoke all on function public.confirmer_dated_limits_internal(uuid,uuid,uuid,date) from public;

create function public.confirmer_allocation_limits(p_date date)
returns table(balance_type_id uuid,on_date text,safe_available text,current_available text)
language plpgsql volatile security definer set search_path='' as $$
declare company uuid:=public.app_company_id();
begin
  if public.app_role()<>'confirmer' or company is null or p_date is null then raise exception 'Not allowed'; end if;
  return query select t.id, x.on_date::text, x.safe_available::text, x.current_available::text
  from public.balance_types t
  left join lateral public.confirmer_dated_limits_internal(company,auth.uid(),t.id,p_date) x on true
  where t.company_id=company;
end $$;
revoke all on function public.confirmer_allocation_limits(date) from public;
grant execute on function public.confirmer_allocation_limits(date) to authenticated;

create or replace function public.reserve_confirmer_allocation() returns trigger
language plpgsql security definer set search_path='' as $$
declare allowed numeric;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.company_id::text || new.created_by::text || new.balance_type_id::text,2));
  select safe_available into allowed from public.confirmer_dated_limits_internal(new.company_id,new.created_by,new.balance_type_id,new.business_date);
  if allowed is null then raise exception 'Set the initial balance first'; end if;
  if allowed < new.amount then raise exception 'Insufficient available balance for this business date'; end if;
  return new;
end $$;

-- Persist the request key and payload in the same transaction as the allocation.
create table public.allocation_requests (
  company_id uuid not null references public.companies(id),
  actor_id uuid not null references public.profiles(id),
  request_id uuid not null,
  payload jsonb not null,
  allocation_id uuid not null references public.allocations(id),
  created_at timestamptz not null default now(),
  primary key(actor_id,request_id), unique(allocation_id)
);
alter table public.allocation_requests enable row level security;
create policy account_must_be_enabled on public.allocation_requests as restrictive for all to authenticated
  using ((select public.app_account_enabled())) with check ((select public.app_account_enabled()));
revoke all on public.allocation_requests from public, authenticated, anon;
create trigger allocation_requests_immutable before update or delete on public.allocation_requests
  for each row execute function public.reject_financial_mutation();

create function public.record_assigned_allocation_v2(p_request uuid,p_assignment uuid,p_date date,p_sent_local timestamp without time zone,p_type uuid,p_amount numeric,p_reference text,p_notes text) returns uuid
language plpgsql security definer set search_path='' as $$
declare company uuid:=public.app_company_id(); actor uuid:=auth.uid();
  shift_id uuid; s public.device_shifts%rowtype; result uuid; previous public.allocation_requests%rowtype;
  request_data jsonb:=jsonb_build_object('assignment',p_assignment,'date',p_date,'sent_local',p_sent_local,'type',p_type,'amount',p_amount,'reference',coalesce(p_reference,''),'notes',coalesce(p_notes,''));
begin
  if public.app_role()<>'confirmer' or company is null or actor is null or p_request is null then raise exception 'Not allowed'; end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) or p_amount>=1000000000000000000 then raise exception 'Invalid amount precision'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text || p_request::text,3));
  select * into previous from public.allocation_requests where actor_id=actor and request_id=p_request;
  if found then
    if previous.company_id<>company or previous.payload is distinct from request_data then raise exception 'This submission was already used with different details'; end if;
    return previous.allocation_id;
  end if;
  shift_id:=public.ensure_assigned_device_shift(p_assignment,p_date);
  select * into s from public.device_shifts where id=shift_id;
  if s.status not in ('assigned','handover_review','open') then raise exception 'This shift is closed to allocations'; end if;
  insert into public.allocations(company_id,cashier_id,business_date,device_shift_id,sent_local,balance_type_id,amount,reference,notes,created_by)
    values(s.company_id,s.cashier_id,p_date,shift_id,p_sent_local,p_type,p_amount,coalesce(p_reference,''),coalesce(p_notes,''),actor) returning id into result;
  insert into public.allocation_requests(company_id,actor_id,request_id,payload,allocation_id) values(company,actor,p_request,request_data,result);
  return result;
end $$;
revoke all on function public.record_assigned_allocation_v2(uuid,uuid,date,timestamp without time zone,uuid,numeric,text,text) from public;
grant execute on function public.record_assigned_allocation_v2(uuid,uuid,date,timestamp without time zone,uuid,numeric,text,text) to authenticated;
-- Prevent old clients and direct inserts from bypassing the request key and precision validation.
revoke execute on function public.record_assigned_allocation(uuid,date,timestamp without time zone,uuid,numeric,text,text) from authenticated;
revoke insert on public.allocations from authenticated;
notify pgrst, 'reload schema';
commit;
