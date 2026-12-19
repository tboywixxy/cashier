-- DRAFT: requires qa_classification.sql. Not an installable migration.
begin;
create function public.draft_is_qa(p_company uuid,p_kind text,p_id uuid) returns boolean language sql stable security definer set search_path='' as $$ select exists(select 1 from public.qa_record_classifications q where q.company_id=p_company and q.target_kind=p_kind and q.target_id=p_id) $$;
revoke all on function public.draft_is_qa(uuid,text,uuid) from public,anon,authenticated;
create or replace function public.confirmer_dated_limits_internal(p_company uuid, p_confirmer uuid, p_type uuid, p_date date)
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
    from public.receipts r where not public.draft_is_qa(r.company_id,'funding',r.funding_id) and r.company_id=p_company and r.created_by=p_confirmer and r.balance_type_id=p_type
    union all
    select f.business_date, coalesce((select c.corrected_amount from public.corrections c
      where c.target_kind='funding' and c.target_id=f.id order by c.created_at desc,c.id desc limit 1),f.amount)
    from public.fundings f where not public.draft_is_qa(f.company_id,'funding',f.id) and f.company_id=p_company and f.confirmer_id=p_confirmer and f.balance_type_id=p_type
      and not exists(select 1 from public.receipts r where r.funding_id=f.id)
      and (select t.status from public.transfer_responses t where t.funding_id=f.id order by t.created_at desc,t.id desc limit 1)='confirmed'
    union all
    select a.business_date, -coalesce((select c.corrected_amount from public.corrections c
      where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount)
    from public.allocations a where not public.draft_is_qa(a.company_id,'allocation',a.id) and a.company_id=p_company and a.created_by=p_confirmer and a.balance_type_id=p_type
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

create or replace function public.admin_confirmer_balances(p_date date)
returns table(confirmer_id uuid,balance_type_id uuid,opening text,received text,allocated text,available text)
language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role()<>'company_admin' or company is null or p_date is null then raise exception 'Not allowed'; end if;
  return query
  with receipts as (
    select r.created_by as owner_id,r.balance_type_id,r.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='receipt' and c.target_id=r.id order by c.created_at desc,c.id desc limit 1),r.amount) as amount
    from public.receipts r where not public.draft_is_qa(r.company_id,'funding',r.funding_id) and r.company_id=company
    union all
    select f.confirmer_id,f.balance_type_id,f.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='funding' and c.target_id=f.id order by c.created_at desc,c.id desc limit 1),f.amount)
    from public.fundings f where not public.draft_is_qa(f.company_id,'funding',f.id) and f.company_id=company and not exists(select 1 from public.receipts r where r.funding_id=f.id)
      and (select tr.status from public.transfer_responses tr where tr.funding_id=f.id order by tr.created_at desc,tr.id desc limit 1)='confirmed'
  ), allocations as (
    select a.created_by as owner_id,a.balance_type_id,a.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount) as amount
    from public.allocations a where not public.draft_is_qa(a.company_id,'allocation',a.id) and a.company_id=company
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

create or replace function public.confirmer_available() returns table(balance_type_id uuid,initial text,received text,allocated text,available text) language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role()<>'confirmer' then raise exception 'Not allowed'; end if;
  return query select t.id,coalesce(ic.corrected_amount,i.amount)::text,coalesce(r.amount,0)::text,coalesce(a.amount,0)::text,
    case when i.amount is null then null else (coalesce(ic.corrected_amount,i.amount)+coalesce(r.amount,0)-coalesce(a.amount,0))::text end
  from public.balance_types t
  left join public.confirmer_initial_balances i on i.company_id=company and i.confirmer_id=auth.uid() and i.balance_type_id=t.id
  left join lateral (select corrected_amount from public.confirmer_initial_corrections where initial_id=i.id order by created_at desc,id desc limit 1) ic on true
  left join lateral (
    select coalesce((select sum(coalesce(c.corrected_amount,x.amount)) from public.receipts x left join lateral (select corrected_amount from public.corrections where target_kind='receipt' and target_id=x.id order by created_at desc,id desc limit 1) c on true where not public.draft_is_qa(x.company_id,'funding',x.funding_id) and x.company_id=company and x.created_by=auth.uid() and x.balance_type_id=t.id),0)
      + coalesce((select sum(coalesce(c.corrected_amount,f.amount)) from public.fundings f left join lateral (select corrected_amount from public.corrections where target_kind='funding' and target_id=f.id order by created_at desc,id desc limit 1) c on true where not public.draft_is_qa(f.company_id,'funding',f.id) and f.company_id=company and f.confirmer_id=auth.uid() and f.balance_type_id=t.id and not exists(select 1 from public.receipts where funding_id=f.id) and (select status from public.transfer_responses where funding_id=f.id order by created_at desc,id desc limit 1)='confirmed'),0) as amount
  ) r on true
  left join lateral (select sum(coalesce(c.corrected_amount,x.amount)) as amount from public.allocations x left join lateral (select corrected_amount from public.corrections where target_kind='allocation' and target_id=x.id order by created_at desc,id desc limit 1) c on true where not public.draft_is_qa(x.company_id,'allocation',x.id) and x.company_id=company and x.created_by=auth.uid() and x.balance_type_id=t.id) a on true
  where t.company_id=company;
end $$;

create or replace function public.confirmer_balance_for(p_company uuid,p_confirmer uuid,p_type uuid) returns numeric language sql stable security definer set search_path='' as $$
  select coalesce((select corrected_amount from public.confirmer_initial_corrections where initial_id=i.id order by created_at desc,id desc limit 1),i.amount)
  + coalesce((select sum(coalesce(c.corrected_amount,r.amount)) from public.receipts r left join lateral (select corrected_amount from public.corrections where target_kind='receipt' and target_id=r.id order by created_at desc,id desc limit 1) c on true where not public.draft_is_qa(r.company_id,'funding',r.funding_id) and r.company_id=p_company and r.created_by=p_confirmer and r.balance_type_id=p_type),0)
  + coalesce((select sum(coalesce(c.corrected_amount,f.amount)) from public.fundings f left join lateral (select corrected_amount from public.corrections where target_kind='funding' and target_id=f.id order by created_at desc,id desc limit 1) c on true where not public.draft_is_qa(f.company_id,'funding',f.id) and f.company_id=p_company and f.confirmer_id=p_confirmer and f.balance_type_id=p_type and not exists(select 1 from public.receipts where funding_id=f.id) and (select status from public.transfer_responses where funding_id=f.id order by created_at desc,id desc limit 1)='confirmed'),0)
  - coalesce((select sum(coalesce(c.corrected_amount,a.amount)) from public.allocations a left join lateral (select corrected_amount from public.corrections where target_kind='allocation' and target_id=a.id order by created_at desc,id desc limit 1) c on true where not public.draft_is_qa(a.company_id,'allocation',a.id) and a.company_id=p_company and a.created_by=p_confirmer and a.balance_type_id=p_type),0)
  from public.confirmer_initial_balances i where i.company_id=p_company and i.confirmer_id=p_confirmer and i.balance_type_id=p_type
$$;

create or replace function public.reconciliation_confirmer_balances(p_date date)
returns table(confirmer_id uuid,balance_type_id uuid,opening text,received text,allocated text,available text)
language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role()<>'company_admin' or company is null or p_date is null then raise exception 'Not allowed'; end if;
  return query
  with receipts as (
    select r.created_by as owner_id,r.balance_type_id,r.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='receipt' and c.target_id=r.id order by c.created_at desc,c.id desc limit 1),r.amount) as amount
    from public.receipts r where not public.draft_is_qa(r.company_id,'funding',r.funding_id) and r.company_id=company and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id=company and e.target_kind='funding' and e.target_id=r.funding_id order by e.id desc limit 1),false)=false
    union all
    select f.confirmer_id,f.balance_type_id,f.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='funding' and c.target_id=f.id order by c.created_at desc,c.id desc limit 1),f.amount)
    from public.fundings f where not public.draft_is_qa(f.company_id,'funding',f.id) and f.company_id=company and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id=company and e.target_kind='funding' and e.target_id=f.id order by e.id desc limit 1),false)=false and not exists(select 1 from public.receipts r where r.funding_id=f.id)
      and (select tr.status from public.transfer_responses tr where tr.funding_id=f.id order by tr.created_at desc,tr.id desc limit 1)='confirmed'
  ), allocations as (
    select a.created_by as owner_id,a.balance_type_id,a.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount) as amount
    from public.allocations a where not public.draft_is_qa(a.company_id,'allocation',a.id) and a.company_id=company and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id=company and e.target_kind='allocation' and e.target_id=a.id order by e.id desc limit 1),false)=false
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
commit;
