-- Remove initial/starting balance requirements completely while preserving any existing historical data.
-- Safe to run in Supabase SQL Editor even if 202612200026_remove_starting_balance.sql was or was not applied yet.
begin;

-- 1. Allow cashier shifts to start without an opening balance.
alter table public.device_shift_balances alter column opening_amount drop not null;

-- 2. Remove the initial-balance / available-ceiling block when confirmers send money to cashiers.
create or replace function public.reserve_confirmer_allocation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(new.company_id::text || new.created_by::text || new.balance_type_id::text, 2)
  );
  return new;
end $$;

-- 3. Ensure start_cashier_shift_without_opening exists and works without opening balances.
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
  select count(*) into count_types from public.balance_types where company_id = s.company_id and active and lower(trim(name)) in ('naira', 'voda', 'mtn');
  if count_types = 0 then raise exception 'No money types are available'; end if;
  insert into public.device_shift_balances(company_id, shift_id, balance_type_id, opening_amount, opening_reason)
    select s.company_id, s.id, t.id, null, '' from public.balance_types t
    where t.company_id = s.company_id and t.active and lower(trim(t.name)) in ('naira', 'voda', 'mtn');
  update public.device_shifts set status = 'open', started_at = now() where id = s.id;
  perform public.device_audit(s.company_id, s.id, s.cashier_id, 'device.shift_opened', jsonb_build_object('business_date', s.business_date, 'period', s.period));
  return shift_id;
end $$;
revoke all on function public.start_cashier_shift_without_opening(uuid, date) from public, anon;
grant execute on function public.start_cashier_shift_without_opening(uuid, date) to authenticated;

-- 4. Default missing initial balances to 0 instead of NULL in all balance RPCs.
create or replace function public.confirmer_available()
returns table(balance_type_id uuid, initial text, received text, allocated text, available text)
language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role() <> 'confirmer' then raise exception 'Not allowed'; end if;
  return query
  select
    t.id,
    coalesce(ic.corrected_amount, i.amount, 0)::text,
    coalesce(r.amount, 0)::text,
    coalesce(a.amount, 0)::text,
    (coalesce(ic.corrected_amount, i.amount, 0) + coalesce(r.amount, 0) - coalesce(a.amount, 0))::text
  from public.balance_types t
  left join public.confirmer_initial_balances i on i.company_id = company and i.confirmer_id = auth.uid() and i.balance_type_id = t.id
  left join lateral (
    select corrected_amount from public.confirmer_initial_corrections where initial_id = i.id order by created_at desc, id desc limit 1
  ) ic on true
  left join lateral (
    select
      coalesce((select sum(coalesce(c.corrected_amount, x.amount)) from public.receipts x
        left join lateral (select corrected_amount from public.corrections where target_kind = 'receipt' and target_id = x.id order by created_at desc, id desc limit 1) c on true
        where x.company_id = company and x.created_by = auth.uid() and x.balance_type_id = t.id), 0)
      + coalesce((select sum(coalesce(c.corrected_amount, f.amount)) from public.fundings f
        left join lateral (select corrected_amount from public.corrections where target_kind = 'funding' and target_id = f.id order by created_at desc, id desc limit 1) c on true
        where f.company_id = company and f.confirmer_id = auth.uid() and f.balance_type_id = t.id
          and not exists(select 1 from public.receipts where funding_id = f.id)
          and (select status from public.transfer_responses where funding_id = f.id order by created_at desc, id desc limit 1) in ('confirmed', 'recorded')), 0) as amount
  ) r on true
  left join lateral (
    select sum(coalesce(c.corrected_amount, x.amount)) as amount from public.allocations x
    left join lateral (select corrected_amount from public.corrections where target_kind = 'allocation' and target_id = x.id order by created_at desc, id desc limit 1) c on true
    where x.company_id = company and x.created_by = auth.uid() and x.balance_type_id = t.id
  ) a on true
  where t.company_id = company;
end $$;

create or replace function public.confirmer_balance_for(p_company uuid, p_confirmer uuid, p_type uuid)
returns numeric language sql stable security definer set search_path = '' as $$
  select
    coalesce((
      select coalesce((select corrected_amount from public.confirmer_initial_corrections where initial_id = i.id order by created_at desc, id desc limit 1), i.amount)
      from public.confirmer_initial_balances i
      where i.company_id = p_company and i.confirmer_id = p_confirmer and i.balance_type_id = p_type
    ), 0)
    + coalesce((select sum(coalesce(c.corrected_amount, r.amount)) from public.receipts r
      left join lateral (select corrected_amount from public.corrections where target_kind = 'receipt' and target_id = r.id order by created_at desc, id desc limit 1) c on true
      where r.company_id = p_company and r.created_by = p_confirmer and r.balance_type_id = p_type), 0)
    + coalesce((select sum(coalesce(c.corrected_amount, f.amount)) from public.fundings f
      left join lateral (select corrected_amount from public.corrections where target_kind = 'funding' and target_id = f.id order by created_at desc, id desc limit 1) c on true
      where f.company_id = p_company and f.confirmer_id = p_confirmer and f.balance_type_id = p_type
        and not exists(select 1 from public.receipts where funding_id = f.id)
        and (select status from public.transfer_responses where funding_id = f.id order by created_at desc, id desc limit 1) in ('confirmed', 'recorded')), 0)
    - coalesce((select sum(coalesce(c.corrected_amount, a.amount)) from public.allocations a
      left join lateral (select corrected_amount from public.corrections where target_kind = 'allocation' and target_id = a.id order by created_at desc, id desc limit 1) c on true
      where a.company_id = p_company and a.created_by = p_confirmer and a.balance_type_id = p_type), 0)
$$;

create or replace function public.admin_confirmer_balances(p_date date)
returns table(confirmer_id uuid, balance_type_id uuid, opening text, received text, allocated text, available text)
language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role() <> 'company_admin' or company is null or p_date is null then raise exception 'Not allowed'; end if;
  return query
  with receipts as (
    select r.created_by as owner_id, r.balance_type_id, r.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'receipt' and c.target_id = r.id order by c.created_at desc, c.id desc limit 1), r.amount) as amount
    from public.receipts r where r.company_id = company
    union all
    select f.confirmer_id, f.balance_type_id, f.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'funding' and c.target_id = f.id order by c.created_at desc, c.id desc limit 1), f.amount)
    from public.fundings f where f.company_id = company and not exists(select 1 from public.receipts r where r.funding_id = f.id)
      and (select tr.status from public.transfer_responses tr where tr.funding_id = f.id order by tr.created_at desc, tr.id desc limit 1) in ('confirmed', 'recorded')
  ), allocations as (
    select a.created_by as owner_id, a.balance_type_id, a.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'allocation' and c.target_id = a.id order by c.created_at desc, c.id desc limit 1), a.amount) as amount
    from public.allocations a where a.company_id = company
  ), amounts as (
    select p.id as owner_id, t.id as type_id,
      coalesce((select ic.corrected_amount from public.confirmer_initial_corrections ic where ic.initial_id = i.id order by ic.created_at desc, ic.id desc limit 1), i.amount, 0) as initial,
      coalesce((select sum(r.amount) from receipts r where r.owner_id = p.id and r.balance_type_id = t.id and r.business_date < p_date), 0) as before_received,
      coalesce((select sum(a.amount) from allocations a where a.owner_id = p.id and a.balance_type_id = t.id and a.business_date < p_date), 0) as before_allocated,
      coalesce((select sum(r.amount) from receipts r where r.owner_id = p.id and r.balance_type_id = t.id and r.business_date = p_date), 0) as day_received,
      coalesce((select sum(a.amount) from allocations a where a.owner_id = p.id and a.balance_type_id = t.id and a.business_date = p_date), 0) as day_allocated
    from public.profiles p cross join public.balance_types t
    left join public.confirmer_initial_balances i on i.company_id = company and i.confirmer_id = p.id and i.balance_type_id = t.id
    where p.company_id = company and p.role = 'confirmer' and t.company_id = company
  )
  select x.owner_id, x.type_id,
    (x.initial + x.before_received - x.before_allocated)::text,
    x.day_received::text, x.day_allocated::text,
    (x.initial + x.before_received - x.before_allocated + x.day_received - x.day_allocated)::text
  from amounts x;
end $$;

create or replace function public.reconciliation_confirmer_balances(p_date date)
returns table(confirmer_id uuid, balance_type_id uuid, opening text, received text, allocated text, available text)
language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role() <> 'company_admin' or company is null or p_date is null then raise exception 'Not allowed'; end if;
  return query
  with receipts as (
    select r.created_by as owner_id, r.balance_type_id, r.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'receipt' and c.target_id = r.id order by c.created_at desc, c.id desc limit 1), r.amount) as amount
    from public.receipts r where r.company_id = company and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_kind = 'funding' and e.target_id = r.funding_id order by e.id desc limit 1), false) = false
    union all
    select f.confirmer_id, f.balance_type_id, f.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'funding' and c.target_id = f.id order by c.created_at desc, c.id desc limit 1), f.amount)
    from public.fundings f where f.company_id = company and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_kind = 'funding' and e.target_id = f.id order by e.id desc limit 1), false) = false and not exists(select 1 from public.receipts r where r.funding_id = f.id)
      and (select tr.status from public.transfer_responses tr where tr.funding_id = f.id order by tr.created_at desc, tr.id desc limit 1) in ('confirmed', 'recorded')
  ), allocations as (
    select a.created_by as owner_id, a.balance_type_id, a.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'allocation' and c.target_id = a.id order by c.created_at desc, c.id desc limit 1), a.amount) as amount
    from public.allocations a where a.company_id = company and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_kind = 'allocation' and e.target_id = a.id order by e.id desc limit 1), false) = false
  ), amounts as (
    select p.id as owner_id, t.id as type_id,
      coalesce((select ic.corrected_amount from public.confirmer_initial_corrections ic where ic.initial_id = i.id order by ic.created_at desc, ic.id desc limit 1), i.amount, 0) as initial,
      coalesce((select sum(r.amount) from receipts r where r.owner_id = p.id and r.balance_type_id = t.id and r.business_date < p_date), 0) as before_received,
      coalesce((select sum(a.amount) from allocations a where a.owner_id = p.id and a.balance_type_id = t.id and a.business_date < p_date), 0) as before_allocated,
      coalesce((select sum(r.amount) from receipts r where r.owner_id = p.id and r.balance_type_id = t.id and r.business_date = p_date), 0) as day_received,
      coalesce((select sum(a.amount) from allocations a where a.owner_id = p.id and a.balance_type_id = t.id and a.business_date = p_date), 0) as day_allocated
    from public.profiles p cross join public.balance_types t
    left join public.confirmer_initial_balances i on i.company_id = company and i.confirmer_id = p.id and i.balance_type_id = t.id
    where p.company_id = company and p.role = 'confirmer' and t.company_id = company
  )
  select x.owner_id, x.type_id,
    (x.initial + x.before_received - x.before_allocated)::text,
    x.day_received::text, x.day_allocated::text,
    (x.initial + x.before_received - x.before_allocated + x.day_received - x.day_allocated)::text
  from amounts x;
end $$;

create or replace function public.confirmer_dated_limits_internal(p_company uuid, p_confirmer uuid, p_type uuid, p_date date)
returns table(on_date numeric, safe_available numeric, current_available numeric)
language sql volatile security definer set search_path = '' as $$
  with initial as (
    select coalesce((
      select coalesce((select c.corrected_amount from public.confirmer_initial_corrections c
        where c.initial_id = i.id order by c.created_at desc, c.id desc limit 1), i.amount)
      from public.confirmer_initial_balances i
      where i.company_id = p_company and i.confirmer_id = p_confirmer and i.balance_type_id = p_type
    ), 0::numeric) as amount
  ), events as (
    select r.business_date, coalesce((select c.corrected_amount from public.corrections c
      where c.target_kind = 'receipt' and c.target_id = r.id order by c.created_at desc, c.id desc limit 1), r.amount) as delta
    from public.receipts r where r.company_id = p_company and r.created_by = p_confirmer and r.balance_type_id = p_type
    union all
    select f.business_date, coalesce((select c.corrected_amount from public.corrections c
      where c.target_kind = 'funding' and c.target_id = f.id order by c.created_at desc, c.id desc limit 1), f.amount)
    from public.fundings f where f.company_id = p_company and f.confirmer_id = p_confirmer and f.balance_type_id = p_type
      and not exists(select 1 from public.receipts r where r.funding_id = f.id)
      and (select t.status from public.transfer_responses t where t.funding_id = f.id order by t.created_at desc, t.id desc limit 1) in ('confirmed', 'recorded')
    union all
    select a.business_date, -coalesce((select c.corrected_amount from public.corrections c
      where c.target_kind = 'allocation' and c.target_id = a.id order by c.created_at desc, c.id desc limit 1), a.amount)
    from public.allocations a where a.company_id = p_company and a.created_by = p_confirmer and a.balance_type_id = p_type
  ), daily as (
    select business_date, sum(delta) as delta from events group by business_date
    union all select p_date, 0::numeric
  ), grouped as (
    select business_date, sum(delta) as delta from daily group by business_date
  ), balances as (
    select business_date, i.amount + sum(g.delta) over (order by business_date rows unbounded preceding) as balance
    from grouped g cross join initial i
  )
  select (select b.balance from balances b where b.business_date = p_date),
         (select min(b.balance) from balances b where b.business_date >= p_date),
         (select b.balance from balances b order by b.business_date desc limit 1)
$$;

-- 5. Do not block transfer corrections due to missing initial balance.
create or replace function public.guard_transfer_correction() returns trigger
language plpgsql security definer set search_path = '' as $$
declare response public.transfer_responses%rowtype; owner_id uuid; company uuid; type_id uuid;
begin
  if new.target_kind not in ('funding', 'allocation', 'receipt') then return new; end if;
  if new.target_kind in ('funding', 'allocation') and new.corrected_amount <= 0 then raise exception 'Transfer amount must remain positive'; end if;
  if new.target_kind = 'receipt' then
    select company_id, created_by, balance_type_id into company, owner_id, type_id from public.receipts where id = new.target_id for update;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || owner_id::text || type_id::text, 2));
    return new;
  end if;
  if new.target_kind = 'funding' then
    select company_id, confirmer_id, balance_type_id into company, owner_id, type_id from public.fundings where id = new.target_id for update;
    select * into response from public.transfer_responses where funding_id = new.target_id order by created_at desc, id desc limit 1;
    if exists(select 1 from public.receipts where funding_id = new.target_id) then raise exception 'Confirmed transfers cannot be changed'; end if;
  else
    select company_id, created_by, balance_type_id into company, owner_id, type_id from public.allocations where id = new.target_id for update;
    select * into response from public.transfer_responses where allocation_id = new.target_id order by created_at desc, id desc limit 1;
    if exists(select 1 from public.acknowledgements where allocation_id = new.target_id) then raise exception 'Confirmed transfers cannot be changed'; end if;
  end if;
  if response.id is not null and (
    response.status in ('confirmed', 'recorded')
    or exists(select 1 from public.transfer_problem_reviews where response_id = response.id)
    or (public.app_role() <> 'company_admin' and not (new.target_kind = 'allocation' and public.app_role() = 'confirmer' and owner_id = auth.uid() and response.status = 'disputed'))
  ) then raise exception 'Confirmed or reviewed transfers cannot be changed'; end if;
  if new.target_kind = 'allocation' then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || owner_id::text || type_id::text, 2));
  end if;
  return new;
end $$;

-- 6. Disable initial-balance & legacy starting-balance RPCs from browser clients.
do $$
begin
  if to_regprocedure('public.set_confirmer_initial_balance(uuid,numeric)') is not null then
    revoke all on function public.set_confirmer_initial_balance(uuid, numeric) from public, anon, authenticated;
  end if;
  if to_regprocedure('public.admin_set_confirmer_initial_balance(uuid,uuid,numeric)') is not null then
    revoke execute on function public.admin_set_confirmer_initial_balance(uuid, uuid, numeric) from authenticated;
  end if;
  if to_regprocedure('public.correct_confirmer_initial(uuid,numeric,text)') is not null then
    revoke execute on function public.correct_confirmer_initial(uuid, numeric, text) from authenticated;
  end if;
  if to_regprocedure('public.start_simple_cashier_shift(uuid,date,jsonb)') is not null then
    revoke execute on function public.start_simple_cashier_shift(uuid, date, jsonb) from authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
