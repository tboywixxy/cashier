-- READ-ONLY PREVIEW. Run as a suitably privileged database reader on the
-- verified project. This script issues one SELECT and makes no changes.
-- Exact reference matches may exist in more than one company. A match is not
-- proof until company, date, amount, parties and confirmation are reviewed.
-- Related records and correction rows are evidence, not QA classifications.
with recursive expected_transfers(kind,reference,expected_date,expected_amount) as (
  values
    ('funding','QA-TEST-20261218-01',date '2026-12-20',1::numeric),
    ('allocation','QA-TEST-20261218-01-A',date '2026-12-20',1::numeric),
    ('funding','QA-TEST-20261218-02',date '2026-12-20',1::numeric),
    ('allocation','QA-TEST-20261218-02-A',date '2026-12-20',1::numeric),
    ('funding','QA-TEST-20261222-DEEP-01',date '2026-12-22',10::numeric),
    ('allocation','QA-TEST-20261222-DEEP-01-A',date '2026-12-22',7::numeric)
), expected_shifts(id,expected_date,expected_period) as (
  values ('33a285fe-864f-4445-afc0-ddfb4b8ba3cb'::uuid,date '2026-12-22','morning'),
         ('fff4a367-7fd8-4dc2-aad1-568f30011ac2'::uuid,date '2026-12-22','night')
), all_transfers as (
  select 'funding'::text as kind,f.id,f.company_id,f.reference,f.business_date,f.amount,f.created_at,
    f.confirmer_id as recipient_id,f.created_by as sender_id,f.balance_type_id,null::uuid as device_shift_id
  from public.fundings f where exists(select 1 from expected_transfers e where e.kind='funding' and e.reference=f.reference)
  union all
  select 'allocation',a.id,a.company_id,a.reference,a.business_date,a.amount,a.created_at,
    a.cashier_id,a.created_by,a.balance_type_id,a.device_shift_id
  from public.allocations a where exists(select 1 from expected_transfers e where e.kind='allocation' and e.reference=a.reference)
), target_shifts as (
  -- Include both explicitly confirmed shifts and any other shift directly
  -- linked from a matched allocation. Only the former are confirmed as QA.
  select s.*, exists(select 1 from expected_shifts e where e.id=s.id) as user_confirmed_shift
  from public.device_shifts s
  where exists(select 1 from expected_shifts e where e.id=s.id)
     or exists(select 1 from all_transfers t where t.kind='allocation' and t.device_shift_id=s.id and t.company_id=s.company_id)
), shift_chain(root_id,shift_id,company_id,path) as (
  select s.id,s.id,s.company_id,array[s.id] from target_shifts s
  union all
  select chain.root_id,s.id,s.company_id,chain.path || s.id
  from shift_chain chain join public.device_shifts s on s.previous_shift_id=chain.shift_id and s.company_id=chain.company_id
  where not (s.id=any(chain.path))
), shift_allocations as (
  -- Every allocation on a target or directly linked shift is shown for review;
  -- unrelated transfers are not thereby confirmed as QA.
  select a.* from public.allocations a join target_shifts s on s.id=a.device_shift_id and s.company_id=a.company_id
), candidate_allocations as (
  select id,company_id from all_transfers where kind='allocation'
  union select id,company_id from shift_allocations
), linked_receipts as (
  select r.* from public.receipts r join all_transfers f on f.kind='funding' and f.id=r.funding_id and f.company_id=r.company_id
), linked_responses as (
  select r.* from public.transfer_responses r
  where exists(select 1 from all_transfers t where t.kind='funding' and t.id=r.funding_id and t.company_id=r.company_id)
     or exists(select 1 from candidate_allocations a where a.id=r.allocation_id and a.company_id=r.company_id)
), linked_reports as (
  select r.* from public.device_shift_reports r join target_shifts s on s.id=r.shift_id and s.company_id=r.company_id
), linked_lines as (
  select l.* from public.device_shift_report_lines l join linked_reports r on r.id=l.report_id and r.company_id=l.company_id
), candidate_snapshots as (
  -- Snapshots have no transfer foreign key. Same-owner/type/date is only a
  -- candidate relationship, not proof they were created for these transfers.
  select distinct b.* from public.balance_snapshots b join all_transfers f
    on b.company_id=f.company_id and b.confirmer_id=case when f.kind='funding' then f.recipient_id else f.sender_id end
      and b.balance_type_id=f.balance_type_id and b.business_date=f.business_date
), correction_targets as (
  select kind,id,company_id from all_transfers
  union select 'allocation',id,company_id from candidate_allocations
  union select 'receipt',id,company_id from linked_receipts
  union select 'balance_snapshot',id,company_id from candidate_snapshots
), related_ids as (
  select id,company_id from all_transfers
  union select id,company_id from candidate_allocations
  union select id,company_id from linked_receipts
  union select id,company_id from linked_responses
  union select id,company_id from linked_reports
  union select id,company_id from linked_lines
  union select id,company_id from candidate_snapshots
  union select s.id,s.company_id from target_shifts s
  union select s.shift_id,s.company_id from shift_chain s
), preview(category,record) as (
  select 'expected_transfer_match',jsonb_build_object('expected',to_jsonb(e),'match_count',(select count(*) from all_transfers t where t.kind=e.kind and t.reference=e.reference),
    'matches',coalesce((select jsonb_agg(to_jsonb(t) order by t.company_id,t.id) from all_transfers t where t.kind=e.kind and t.reference=e.reference),'[]'::jsonb))
  from expected_transfers e
  union all select 'expected_shift_match',jsonb_build_object('expected',to_jsonb(e),'match',to_jsonb(s),'device_name',d.name,'cashier_name',p.full_name)
  from expected_shifts e left join public.device_shifts s on s.id=e.id
    left join public.devices d on d.id=s.device_id and d.company_id=s.company_id
    left join public.profiles p on p.id=s.cashier_id and p.company_id=s.company_id
  union all select 'linked_shift_not_automatically_qa',to_jsonb(s) from target_shifts s where not s.user_confirmed_shift
  union all select 'shift_allocation_review_not_automatically_qa',to_jsonb(a) || jsonb_build_object('exact_confirmed_reference_match',exists(select 1 from all_transfers t where t.kind='allocation' and t.id=a.id and t.company_id=a.company_id)) from shift_allocations a
  union all select 'direct_legacy_receipt',to_jsonb(r) from linked_receipts r
  union all select 'response_linked_to_target_or_shift_candidate',to_jsonb(r) from linked_responses r
  union all select 'transfer_problem_review',to_jsonb(p) from public.transfer_problem_reviews p join linked_responses r on r.id=p.response_id and r.company_id=p.company_id
  union all select 'legacy_acknowledgement',to_jsonb(k) from public.acknowledgements k join candidate_allocations a on a.id=k.allocation_id and a.company_id=k.company_id
  union all select 'shift_balance_and_review_notes',to_jsonb(b) from public.device_shift_balances b join target_shifts s on s.id=b.shift_id and s.company_id=b.company_id
  union all select 'shift_movement_review_not_automatically_qa',to_jsonb(m) from public.device_shift_movements m join target_shifts s on s.id=m.shift_id and s.company_id=m.company_id
  union all select 'shift_report',to_jsonb(r) from linked_reports r
  union all select 'shift_report_line',to_jsonb(l) from linked_lines l
  union all select 'report_line_correction_not_confirmed_qa',to_jsonb(c) from public.device_report_corrections c join linked_lines l on l.id=c.line_id and l.company_id=c.company_id
  union all select 'snapshot_candidate_not_confirmed_qa',to_jsonb(b) from candidate_snapshots b
  union all select 'financial_correction_not_confirmed_qa',to_jsonb(c) from public.corrections c join correction_targets t on t.kind=c.target_kind and t.id=c.target_id and t.company_id=c.company_id
  union all select 'reconciliation_exclusion_event',to_jsonb(e) from public.reconciliation_exclusion_events e join all_transfers t on t.kind=e.target_kind and t.id=e.target_id and t.company_id=e.company_id
  union all select 'audit_event',to_jsonb(a) from public.audit_events a join related_ids r on r.id=a.subject_id and r.company_id=a.company_id
  union all select 'subsequent_handover_dependency_not_automatically_qa',to_jsonb(s) || jsonb_build_object('root_shift_id',chain.root_id,'handover_depth',cardinality(chain.path)-1)
  from shift_chain chain join public.device_shifts s on s.id=chain.shift_id and s.company_id=chain.company_id where chain.root_id<>chain.shift_id
  union all select 'subsequent_handover_balance_review_not_automatically_qa',to_jsonb(b) || jsonb_build_object('root_shift_id',chain.root_id,'handover_depth',cardinality(chain.path)-1)
  from shift_chain chain join public.device_shift_balances b on b.shift_id=chain.shift_id and b.company_id=chain.company_id where chain.root_id<>chain.shift_id
)
select category,record from preview order by category,record::text;
