-- READ ONLY. Run in the correct project using a database role allowed to read
-- financial tables. Do not alter, exclude, correct, or delete records here.
-- Confirm the company and balance type before interpreting any result.
select c.name as company, p.full_name as confirmer, t.name as balance_type,
       i.company_id, i.confirmer_id, i.balance_type_id,
       coalesce((select x.corrected_amount from public.confirmer_initial_corrections x
                 where x.initial_id=i.id order by x.created_at desc,x.id desc limit 1),i.amount) as effective_initial,
       public.confirmer_balance_for(i.company_id,i.confirmer_id,i.balance_type_id) as operational_available
from public.confirmer_initial_balances i
join public.balance_types t on t.id=i.balance_type_id and t.company_id=i.company_id
join public.profiles p on p.id=i.confirmer_id and p.company_id=i.company_id
join public.companies c on c.id=i.company_id
where t.name ilike '%voda%'
order by c.name,p.full_name,t.name;

-- These rows are evidence to reconcile, not proof that a reference is QA data.
-- Confirm funding status, legacy receipts, corrections, and linked allocation
-- ownership before explaining a balance or proposing any classification.
select 'funding' as kind, f.id, f.company_id, f.confirmer_id, f.business_date,
       f.amount, f.reference, f.created_at,
       (select c.corrected_amount from public.corrections c where c.target_kind='funding' and c.target_id=f.id order by c.created_at desc,c.id desc limit 1) as corrected_amount,
       (select r.status from public.transfer_responses r where r.funding_id=f.id order by r.created_at desc,r.id desc limit 1) as latest_response,
       exists(select 1 from public.receipts r where r.funding_id=f.id) as has_legacy_receipt
from public.fundings f join public.balance_types t on t.id=f.balance_type_id and t.company_id=f.company_id
where t.name ilike '%voda%'
union all
select 'receipt', r.id, r.company_id, r.created_by, r.business_date, r.amount, r.reference, r.created_at,
       (select c.corrected_amount from public.corrections c where c.target_kind='receipt' and c.target_id=r.id order by c.created_at desc,c.id desc limit 1),
       null::text, false
from public.receipts r join public.balance_types t on t.id=r.balance_type_id and t.company_id=r.company_id
where t.name ilike '%voda%'
union all
select 'allocation', a.id, a.company_id, a.created_by, a.business_date, a.amount, a.reference, a.created_at,
       (select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),
       (select r.status from public.transfer_responses r where r.allocation_id=a.id order by r.created_at desc,r.id desc limit 1), false
from public.allocations a join public.balance_types t on t.id=a.balance_type_id and t.company_id=a.company_id
where t.name ilike '%voda%'
order by company_id,confirmer_id,business_date,created_at;
