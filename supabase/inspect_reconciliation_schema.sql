-- READ ONLY. Run with a database owner or suitably privileged SQL Editor role.
-- Schema objects can exist even if migration history is missing or inconsistent.
select name, pg_catalog.to_regprocedure(name) is not null as exists
from (values
  ('public.admin_confirmer_balances(date)'),
  ('public.reconciliation_confirmer_balances(date)'),
  ('public.set_reconciliation_exclusion(text,uuid,boolean,text)'),
  ('public.shift_review_capability()'),
  ('public.shift_review_capability_v3()'),
  ('public.shift_exclusion_status(uuid[])'),
  ('public.review_device_shift_v2(uuid,text,jsonb,boolean)')
) as required(name);

select name, pg_catalog.to_regclass(name) is not null as exists
from (values ('public.reconciliation_exclusion_events'), ('public.device_shift_report_lines'),
  ('public.device_shift_balances_app')) as required(name);

select c.relname as table_name, a.attname as column_name
from pg_catalog.pg_attribute a join pg_catalog.pg_class c on c.oid=a.attrelid
join pg_catalog.pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and not a.attisdropped and a.attnum>0 and
  ((c.relname='device_shift_report_lines' and a.attname='balance_type_id') or
   (c.relname in ('device_shift_balances','device_shift_balances_app') and a.attname in
     ('expected_closing','actual_closing','closing_review_note','closing_reviewed_at')))
order by c.relname,a.attname;

select tablename, policyname, roles, cmd, qual, with_check from pg_catalog.pg_policies
where schemaname='public' and tablename='reconciliation_exclusion_events';
select c.relname as table_name, t.tgname, pg_catalog.pg_get_triggerdef(t.oid) as definition
from pg_catalog.pg_trigger t join pg_catalog.pg_class c on c.oid=t.tgrelid
join pg_catalog.pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and not t.tgisinternal and
  t.tgname in ('reconciliation_exclusion_immutable','guard_shift_pending_receipts');

-- This next query requires the standard Supabase migration history table.
-- The migration list and schema checks must both agree; do not blindly replay.
select version, name from supabase_migrations.schema_migrations
where version in ('202612160012','202612180013','202612180014','202612180015','202612180016','202612180017')
order by version;

-- Identify exact affected records before any proposed exclusion. Do not assume
-- that a reference is unique across companies. Confirm company, IDs and amounts.
select 'funding' as kind, f.id, f.company_id, f.reference, f.business_date,
  f.amount, f.sent_at, f.created_at, f.confirmer_id as counterparty_id,
  null::uuid as device_shift_id,
  (select r.status from public.transfer_responses r where r.funding_id=f.id order by r.created_at desc,r.id desc limit 1) as latest_response
from public.fundings f where f.reference in ('QA-TEST-20261218-01','QA-TEST-20261218-02')
union all
select 'allocation', a.id, a.company_id, a.reference, a.business_date,
  a.amount, a.sent_at, a.created_at, a.cashier_id, a.device_shift_id,
  coalesce((select k.status from public.acknowledgements k where k.allocation_id=a.id),
    (select r.status from public.transfer_responses r where r.allocation_id=a.id order by r.created_at desc,r.id desc limit 1))
from public.allocations a where a.reference in ('QA-TEST-20261218-01-A','QA-TEST-20261218-02-A')
order by company_id,reference;

-- Run only if the exclusion table exists. This displays history, not just the
-- latest classification, so an operator can detect prior changes.
select e.* from public.reconciliation_exclusion_events e
where (e.target_kind='funding' and e.target_id in
  (select id from public.fundings where reference in ('QA-TEST-20261218-01','QA-TEST-20261218-02')))
   or (e.target_kind='allocation' and e.target_id in
  (select id from public.allocations where reference in ('QA-TEST-20261218-01-A','QA-TEST-20261218-02-A')))
order by e.id;
-- Generate the exact proposed calls for inspection only. Replace the all-zero
-- company UUID after verifying the preceding record list. This SELECT executes
-- no exclusions. Never run the generated calls until the owner has reviewed them.
select format('select public.set_reconciliation_exclusion(%L, %L::uuid, true, %L);', q.kind,q.id,
  'QA test transfer; no actual funds sent') as proposed_sql
from (
  select 'funding'::text as kind, id, company_id, reference from public.fundings
  where reference in ('QA-TEST-20261218-01','QA-TEST-20261218-02')
  union all
  select 'allocation', id, company_id, reference from public.allocations
  where reference in ('QA-TEST-20261218-01-A','QA-TEST-20261218-02-A')
) q where q.company_id='00000000-0000-0000-0000-000000000000'::uuid
order by q.reference;
