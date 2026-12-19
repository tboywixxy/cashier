-- READ-ONLY COUNTERFACTUAL. No classifications or writes are performed.
-- Run only with preview_confirmed_qa.sql; review duplicate references, company,
-- participants, amounts, confirmation status, corrections, and shift dependencies first.
-- This models removal of the six EXACT reference matches as a scenario, not an
-- instruction or proof that linked corrections/snapshots/other records are QA.
-- Latest corrections are used, as in the current ledgers; unchanged audit rows remain.
with expected(kind,reference) as (
  values ('funding','QA-TEST-20261218-01'),('allocation','QA-TEST-20261218-01-A'),
    ('funding','QA-TEST-20261218-02'),('allocation','QA-TEST-20261218-02-A'),
    ('funding','QA-TEST-20261222-DEEP-01'),('allocation','QA-TEST-20261222-DEEP-01-A')
), targets as (
  select 'funding'::text as kind,f.id,f.company_id,f.confirmer_id as owner_id,f.balance_type_id,f.business_date
  from public.fundings f join expected e on e.kind='funding' and e.reference=f.reference
  union all
  select 'allocation',a.id,a.company_id,a.created_by,a.balance_type_id,a.business_date
  from public.allocations a join expected e on e.kind='allocation' and e.reference=a.reference
), pairs as (
  select distinct company_id,owner_id,balance_type_id from targets
), events as (
  select r.company_id,r.created_by as owner_id,r.balance_type_id,r.business_date,
    coalesce((select c.corrected_amount from public.corrections c where c.target_kind='receipt' and c.target_id=r.id order by c.created_at desc,c.id desc limit 1),r.amount) as delta,
    exists(select 1 from targets t where t.kind='funding' and t.id=r.funding_id and t.company_id=r.company_id) as hypothetical_qa,
    coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id=r.company_id and e.target_kind='funding' and e.target_id=r.funding_id order by e.id desc limit 1),false) as already_excluded
  from public.receipts r join pairs p on p.company_id=r.company_id and p.owner_id=r.created_by and p.balance_type_id=r.balance_type_id
  union all
  select f.company_id,f.confirmer_id,f.balance_type_id,f.business_date,
    coalesce((select c.corrected_amount from public.corrections c where c.target_kind='funding' and c.target_id=f.id order by c.created_at desc,c.id desc limit 1),f.amount),
    exists(select 1 from targets t where t.kind='funding' and t.id=f.id and t.company_id=f.company_id),
    coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id=f.company_id and e.target_kind='funding' and e.target_id=f.id order by e.id desc limit 1),false)
  from public.fundings f join pairs p on p.company_id=f.company_id and p.owner_id=f.confirmer_id and p.balance_type_id=f.balance_type_id
  where not exists(select 1 from public.receipts r where r.funding_id=f.id)
    and (select r.status from public.transfer_responses r where r.funding_id=f.id order by r.created_at desc,r.id desc limit 1)='confirmed'
  union all
  select a.company_id,a.created_by,a.balance_type_id,a.business_date,
    -coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount),
    exists(select 1 from targets t where t.kind='allocation' and t.id=a.id and t.company_id=a.company_id),
    coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id=a.company_id and e.target_kind='allocation' and e.target_id=a.id order by e.id desc limit 1),false)
  from public.allocations a join pairs p on p.company_id=a.company_id and p.owner_id=a.created_by and p.balance_type_id=a.balance_type_id
), daily as (
  select company_id,owner_id,balance_type_id,business_date,
    sum(delta) as operational_delta,
    sum(case when hypothetical_qa then 0 else delta end) as simulated_operational_delta,
    sum(case when already_excluded then 0 else delta end) as reconciliation_delta,
    sum(case when already_excluded or hypothetical_qa then 0 else delta end) as simulated_reconciliation_delta
  from events group by company_id,owner_id,balance_type_id,business_date
), dates as (
  select company_id,owner_id,balance_type_id,business_date from daily
  union select company_id,owner_id,balance_type_id,business_date from targets
), timeline as (
  select x.company_id,x.owner_id,x.balance_type_id,x.business_date,
    coalesce(d.operational_delta,0) as operational_delta,
    coalesce(d.simulated_operational_delta,0) as simulated_operational_delta,
    coalesce(d.reconciliation_delta,0) as reconciliation_delta,
    coalesce(d.simulated_reconciliation_delta,0) as simulated_reconciliation_delta,
    coalesce((select c.corrected_amount from public.confirmer_initial_corrections c where c.initial_id=i.id order by c.created_at desc,c.id desc limit 1),i.amount) as initial_amount
  from dates x left join daily d on d.company_id=x.company_id and d.owner_id=x.owner_id and d.balance_type_id=x.balance_type_id and d.business_date=x.business_date
  left join public.confirmer_initial_balances i on i.company_id=x.company_id and i.confirmer_id=x.owner_id and i.balance_type_id=x.balance_type_id
), cumulative as (
  select t.*,
    initial_amount + sum(operational_delta) over w as operational_before,
    initial_amount + sum(simulated_operational_delta) over w as operational_if_exact_targets_removed,
    initial_amount + sum(reconciliation_delta) over w as reconciliation_before,
    initial_amount + sum(simulated_reconciliation_delta) over w as reconciliation_if_exact_targets_removed
  from timeline t window w as (partition by company_id,owner_id,balance_type_id order by business_date rows unbounded preceding)
)
select c.company_id,co.name as company,c.owner_id,p.full_name as confirmer,c.balance_type_id,t.name as balance_type,
  c.business_date,c.initial_amount,c.operational_delta,c.simulated_operational_delta,
  c.operational_before,c.operational_if_exact_targets_removed,
  c.reconciliation_before,c.reconciliation_if_exact_targets_removed,
  (c.operational_if_exact_targets_removed < 0) as hypothetical_negative,
  (c.business_date > date '2026-12-20' and c.operational_before is distinct from c.operational_if_exact_targets_removed) as later_business_date_affected
from cumulative c
left join public.companies co on co.id=c.company_id
left join public.profiles p on p.id=c.owner_id and p.company_id=c.company_id
left join public.balance_types t on t.id=c.balance_type_id and t.company_id=c.company_id
order by c.company_id,c.owner_id,c.balance_type_id,c.business_date;
