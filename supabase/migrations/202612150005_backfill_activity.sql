-- The activity triggers in 002 only record new writes. Reconstruct earlier
-- financial events from immutable source rows, preserving their timestamps.
-- Re-running this file does not duplicate events already present.
with historic as (
  select f.company_id, f.created_by as actor_id, f.confirmer_id as affected_actor_id,
    'funding.created'::text as action, f.id as subject_id, f.created_at as occurred_at,
    jsonb_build_object('amount', f.amount::text, 'balance_type_id', f.balance_type_id,
      'business_date', f.business_date) as details
  from public.fundings f
  union all
  select r.company_id, r.created_by, r.created_by, 'receipt.created', r.id, r.created_at,
    jsonb_build_object('amount', r.amount::text, 'balance_type_id', r.balance_type_id,
      'business_date', r.business_date, 'funding_id', r.funding_id)
  from public.receipts r
  union all
  select a.company_id, a.created_by, a.cashier_id, 'allocation.created', a.id, a.created_at,
    jsonb_build_object('amount', a.amount::text, 'balance_type_id', a.balance_type_id,
      'business_date', a.business_date)
  from public.allocations a
  union all
  select k.company_id, k.cashier_id, k.cashier_id, 'allocation.acknowledged', k.id, k.created_at,
    jsonb_build_object('status', k.status, 'note', k.note, 'allocation_id', k.allocation_id,
      'business_date', a.business_date)
  from public.acknowledgements k join public.allocations a on a.id = k.allocation_id
  union all
  select r.company_id, r.cashier_id, r.cashier_id, 'report.submitted', r.id, r.submitted_at,
    jsonb_build_object('business_date', r.business_date, 'period', r.period, 'notes', r.notes)
  from public.daily_reports r
  union all
  select l.company_id, r.cashier_id, r.cashier_id, 'report.line.recorded', l.id, r.submitted_at,
    jsonb_build_object('amount', l.amount::text, 'balance_type_id', l.balance_type_id,
      'business_date', r.business_date, 'period', r.period, 'report_id', r.id)
  from public.report_lines l join public.daily_reports r on r.id = l.report_id
  union all
  select c.company_id, c.author_id,
    coalesce(dr.cashier_id, a.cashier_id, f.confirmer_id, r.created_by),
    'record.corrected', c.id, c.created_at,
    jsonb_strip_nulls(jsonb_build_object('target_kind', c.target_kind,
      'target_id', c.target_id, 'before', c.original_amount::text,
      'after', c.corrected_amount::text, 'reason', c.reason,
      'business_date', coalesce(dr.business_date, a.business_date, f.business_date, r.business_date),
      'period', dr.period))
  from public.corrections c
    left join public.report_lines l on c.target_kind = 'report_line' and l.id = c.target_id
    left join public.daily_reports dr on dr.id = l.report_id
    left join public.allocations a on c.target_kind = 'allocation' and a.id = c.target_id
    left join public.fundings f on c.target_kind = 'funding' and f.id = c.target_id
    left join public.receipts r on c.target_kind = 'receipt' and r.id = c.target_id
)
insert into public.audit_events
  (company_id, actor_id, affected_actor_id, action, subject_id, details, created_at)
select h.company_id, h.actor_id, h.affected_actor_id, h.action, h.subject_id,
  h.details || jsonb_strip_nulls(jsonb_build_object(
    'actor_name', actor.full_name, 'affected_name', affected.full_name)),
  h.occurred_at
from historic h
  join public.profiles actor on actor.id = h.actor_id
  left join public.profiles affected on affected.id = h.affected_actor_id
where not exists (
  select 1 from public.audit_events existing
  where existing.action = h.action and existing.subject_id = h.subject_id
);
