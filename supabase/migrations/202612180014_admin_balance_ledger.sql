-- Business-date ledger for admin review; corrections use the latest recorded values.
begin;
create function public.admin_confirmer_balances(p_date date)
returns table(confirmer_id uuid,balance_type_id uuid,opening text,received text,allocated text,available text)
language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role()<>'company_admin' or company is null or p_date is null then raise exception 'Not allowed'; end if;
  return query
  with receipts as (
    select r.created_by as owner_id,r.balance_type_id,r.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='receipt' and c.target_id=r.id order by c.created_at desc,c.id desc limit 1),r.amount) as amount
    from public.receipts r where r.company_id=company
    union all
    select f.confirmer_id,f.balance_type_id,f.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='funding' and c.target_id=f.id order by c.created_at desc,c.id desc limit 1),f.amount)
    from public.fundings f where f.company_id=company and not exists(select 1 from public.receipts r where r.funding_id=f.id)
      and (select tr.status from public.transfer_responses tr where tr.funding_id=f.id order by tr.created_at desc,tr.id desc limit 1)='confirmed'
  ), allocations as (
    select a.created_by as owner_id,a.balance_type_id,a.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount) as amount
    from public.allocations a where a.company_id=company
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
revoke all on function public.admin_confirmer_balances(date) from public;
grant execute on function public.admin_confirmer_balances(date) to authenticated;
commit;
