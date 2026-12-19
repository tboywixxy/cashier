-- CANDIDATE FOR REVIEW: production changes require owner approval.
-- Generated from 014-017; no transfer is excluded by this script.
-- This SQL does not register migrations in Supabase history.
-- Catalog preflight cannot establish full schema compatibility or verify function bodies.
begin;

do $preflight$
declare item text;
begin
  -- Do not overwrite a partly installed or manually created deployment.
  for item in select p.proname from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in (
      'admin_confirmer_balances','guard_shift_pending_receipts',
      'set_reconciliation_exclusion','reconciliation_confirmer_balances',
      'shift_review_capability','shift_review_capability_v3',
      'shift_exclusion_status','review_device_shift_v2')
  loop raise exception 'Candidate collision: function public.% already exists',item; end loop;
  for item in select c.relname from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname in (
      'reconciliation_exclusion_events','reconciliation_exclusion_lookup',
      'reconciliation_exclusion_events_id_seq')
  loop raise exception 'Candidate collision: relation public.% already exists',item; end loop;
  if exists(select 1 from pg_catalog.pg_trigger t
    where t.tgrelid=pg_catalog.to_regclass('public.device_shifts')
      and t.tgname='guard_shift_pending_receipts' and not t.tgisinternal) then
    raise exception 'Candidate collision: guard_shift_pending_receipts trigger exists';
  end if;
  for item in select x.name from (values
      ('public.companies'),('public.profiles'),('public.balance_types'),
      ('public.receipts'),('public.fundings'),('public.allocations'),
      ('public.transfer_responses'),('public.acknowledgements'),('public.corrections'),
      ('public.confirmer_initial_balances'),('public.confirmer_initial_corrections'),
      ('public.device_shifts'),('public.device_shift_balances'),
      ('public.device_shift_reports'),('public.device_shift_report_lines'),
      ('public.device_report_corrections')) x(name)
    where pg_catalog.to_regclass(x.name) is null
  loop raise exception 'Candidate prerequisite missing: %',item; end loop;
  for item in select x.name from (values
      ('public.submit_device_shift(uuid,jsonb,text)'),
      ('public.review_device_shift(uuid,text)'),
      ('public.correct_device_report_line(uuid,numeric,text)'),
      ('public.reject_financial_mutation()'),('public.app_company_id()'),
      ('public.app_role()'),('public.app_entitled(uuid)'),
      ('public.device_audit(uuid,uuid,uuid,text,jsonb)'),('auth.uid()')) x(name)
    where pg_catalog.to_regprocedure(x.name) is null
  loop raise exception 'Candidate prerequisite missing: %',item; end loop;
  for item in select x.relation_name || '.' || x.column_name from (values
      ('public.device_shift_report_lines','balance_type_id'),
      ('public.device_shift_balances','expected_closing'),
      ('public.device_shift_balances','actual_closing'),
      ('public.device_shift_balances','closing_review_note'),
      ('public.device_shift_balances','closing_reviewed_at'),
      ('public.device_shift_balances','closing_reviewed_by')) x(relation_name,column_name)
    where not exists(select 1 from pg_catalog.pg_attribute a
      where a.attrelid=pg_catalog.to_regclass(x.relation_name) and a.attname=x.column_name
        and a.attnum>0 and not a.attisdropped)
  loop raise exception 'Candidate prerequisite missing: %',item; end loop;
end $preflight$;

-- BEGIN 202612180014_admin_balance_ledger.sql
-- Business-date ledger for admin review; corrections use the latest recorded values.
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
-- END 202612180014_admin_balance_ledger.sql

-- BEGIN 202612180015_reconciliation_exclusions.sql
-- Exclusions affect reconciliation views only. Operational ledgers remain intact.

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
-- END 202612180015_reconciliation_exclusions.sql

-- BEGIN 202612180016_guard_shift_review.sql
-- Require a separate explanation for every difference and reject stale reviews.
-- Migration 015 supplies the immutable reconciliation exclusion history.

do $$
begin
  if pg_catalog.to_regclass('public.reconciliation_exclusion_events') is null
    or not exists (select 1 from pg_catalog.pg_trigger where tgname='guard_shift_pending_receipts' and tgrelid='public.device_shifts'::regclass and not tgisinternal)
    or not exists (select 1 from pg_catalog.pg_attribute where attrelid='public.device_shift_report_lines'::regclass and attname='balance_type_id' and not attisdropped) then
    raise exception 'Apply migrations through 202612180015 before the shift review update';
  end if;
end $$;

create function public.shift_review_capability() returns boolean
language sql stable security definer set search_path='' as $$
  select public.app_role()='company_admin' and public.app_company_id() is not null
$$;
revoke all on function public.shift_review_capability() from public;
grant execute on function public.shift_review_capability() to authenticated;

create function public.shift_exclusion_status(p_shifts uuid[]) returns table(shift_id uuid,has_exclusions boolean)
language plpgsql stable security definer set search_path='' as $$
begin
  if public.app_role()<>'company_admin' or public.app_company_id() is null then raise exception 'Not allowed'; end if;
  return query select s.id,exists(select 1 from public.allocations a where a.device_shift_id=s.id and
    coalesce((select e.excluded from public.reconciliation_exclusion_events e
      where e.company_id=s.company_id and e.target_kind='allocation' and e.target_id=a.id order by e.id desc limit 1),false))
    from public.device_shifts s where s.company_id=public.app_company_id() and s.id=any(p_shifts);
end $$;
revoke all on function public.shift_exclusion_status(uuid[]) from public;
grant execute on function public.shift_exclusion_status(uuid[]) to authenticated;

create function public.review_device_shift_v2(p_shift uuid,p_note text,p_reviews jsonb,p_exclusions_ack boolean)
returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; b public.device_shift_balances%rowtype;
  reported numeric; received numeric; expected numeric; actual numeric; entry jsonb;
  expected_text text; actual_text text; explanation text; has_exclusions boolean; balance_count integer;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or public.app_role()<>'company_admin' or not public.app_entitled(s.company_id)
    or s.status not in ('handover_review','closing_review') then raise exception 'Cannot review shift'; end if;
  if jsonb_typeof(p_reviews) is distinct from 'object' or length(coalesce(p_note,''))>500 then
    raise exception 'Invalid shift review';
  end if;

  -- Serialize with transfer responses, amount corrections, and report corrections.
  perform 1 from public.allocations a where a.device_shift_id=s.id order by a.id for update;
  perform 1 from public.device_shift_report_lines l join public.device_shift_reports r on r.id=l.report_id
    where r.shift_id=s.id order by l.id for update of l;
  select count(*) into balance_count from public.device_shift_balances where shift_id=s.id;
  if balance_count=0 or (select count(*) from jsonb_object_keys(p_reviews))<>balance_count then
    raise exception 'Review every balance type and refresh the shift';
  end if;
  select exists(select 1 from public.allocations a where a.device_shift_id=s.id and
    coalesce((select e.excluded from public.reconciliation_exclusion_events e
      where e.company_id=s.company_id and e.target_kind='allocation' and e.target_id=a.id order by e.id desc limit 1),false))
    into has_exclusions;
  if has_exclusions and p_exclusions_ack is distinct from true then
    raise exception 'Acknowledge excluded transfers before approving';
  end if;

  for b in select * from public.device_shift_balances where shift_id=s.id order by balance_type_id for update loop
    entry := p_reviews->b.balance_type_id::text;
    if jsonb_typeof(entry) is distinct from 'object' or jsonb_typeof(entry->'note') is distinct from 'string' then raise exception 'Review every balance type and refresh the shift'; end if;
    if s.status='handover_review' then
      expected := b.previous_closing; actual := b.opening_amount;
    else
      select coalesce((select c.corrected_amount from public.device_report_corrections c where c.line_id=l.id order by c.created_at desc,c.id desc limit 1),l.amount)
        into reported from public.device_shift_reports r join public.device_shift_report_lines l on l.report_id=r.id
        where r.shift_id=s.id and l.balance_type_id=b.balance_type_id;
      select coalesce(sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount)),0)
        into received from public.allocations a where a.device_shift_id=s.id and a.balance_type_id=b.balance_type_id
          and (exists(select 1 from public.acknowledgements k where k.allocation_id=a.id and k.status='received')
            or (not exists(select 1 from public.acknowledgements k where k.allocation_id=a.id) and
              (select tr.status from public.transfer_responses tr where tr.allocation_id=a.id order by tr.created_at desc,tr.id desc limit 1)='confirmed'));
      if reported is null or b.actual_closing is null then
        raise exception 'Reconciliation is unavailable for a balance type; link the report and closing before approving';
      end if;
      expected := b.opening_amount+received-reported; actual := b.actual_closing;
      if coalesce(entry->>'opening','') !~ '^[0-9]+(\.[0-9]{1,2})?$'
        or coalesce(entry->>'received','') !~ '^[0-9]+(\.[0-9]{1,2})?$'
        or coalesce(entry->>'reported','') !~ '^[0-9]+(\.[0-9]{1,2})?$'
        or b.opening_amount is distinct from (entry->>'opening')::numeric
        or received is distinct from (entry->>'received')::numeric
        or reported is distinct from (entry->>'reported')::numeric then
        raise exception 'Shift figures changed; refresh and review them again';
      end if;
    end if;
    expected_text := entry->>'expected'; actual_text := entry->>'actual';
    if (expected_text is not null and expected_text !~ '^-?[0-9]+(\.[0-9]{1,2})?$')
      or actual_text is null or actual_text !~ '^-?[0-9]+(\.[0-9]{1,2})?$'
      or expected is distinct from expected_text::numeric or actual is distinct from actual_text::numeric then
      raise exception 'Shift figures changed; refresh and review them again';
    end if;
    explanation := trim(coalesce(entry->>'note',''));
    if length(explanation)>500 or ((expected is null or expected<>actual) and explanation='') then
      raise exception 'A separate review note is required for each balance difference';
    end if;
    if s.status='handover_review' then
      update public.device_shift_balances set opening_reviewed_by=auth.uid(),opening_reviewed_at=now(),
        opening_review_note=case when explanation<>'' then explanation else trim(coalesce(p_note,'')) end where id=b.id;
    else
      update public.device_shift_balances set expected_closing=expected,closing_reviewed_by=auth.uid(),closing_reviewed_at=now(),
        closing_review_note=case when explanation<>'' then explanation else trim(coalesce(p_note,'')) end where id=b.id;
    end if;
  end loop;
  update public.device_shifts set status=case when s.status='handover_review' then 'open' else 'closed' end where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.shift_reviewed',
    jsonb_build_object('stage',s.status,'note',trim(coalesce(p_note,'')),'balance_reviews',p_reviews,'excluded_transfers_acknowledged',has_exclusions));
end $$;
revoke all on function public.review_device_shift_v2(uuid,text,jsonb,boolean) from public;
grant execute on function public.review_device_shift_v2(uuid,text,jsonb,boolean) to authenticated;

-- Old callers cannot bypass the per-balance review.
create or replace function public.review_device_shift(p_shift uuid,p_note text) returns void
language plpgsql security definer set search_path='' as $$
begin raise exception 'Use the updated shift review to approve each balance type'; end $$;

-- A correction after approval changes the reviewed figures, so reopen that
-- shift and preserve its former approval in the audit trail.
create or replace function public.correct_device_report_line(p_line uuid,p_amount numeric,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare line public.device_shift_report_lines%rowtype; shift public.device_shifts%rowtype;
  old_amount numeric(20,2); previous_review jsonb;
begin
  if public.app_role()<>'company_admin' then raise exception 'Not allowed'; end if;
  select * into line from public.device_shift_report_lines where id=p_line and company_id=public.app_company_id();
  if not found or p_amount is null or p_amount<0 or p_amount<>round(p_amount,2)
    or length(trim(coalesce(p_reason,'')))=0 or not public.app_entitled(line.company_id) then raise exception 'Invalid correction'; end if;
  select s.* into shift from public.device_shifts s join public.device_shift_reports r on r.shift_id=s.id
    where r.id=line.report_id and s.company_id=line.company_id for update of s;
  if not found then raise exception 'Shift not found'; end if;
  select * into line from public.device_shift_report_lines where id=p_line and company_id=shift.company_id for update;
  select coalesce((select corrected_amount from public.device_report_corrections where line_id=line.id order by created_at desc,id desc limit 1),line.amount) into old_amount;
  if old_amount=p_amount then raise exception 'Correction must change the amount'; end if;
  if shift.status='closed' then
    if not exists(select 1 from public.device_shift_balances b where b.shift_id=shift.id)
      or exists(select 1 from public.device_shift_balances b where b.shift_id=shift.id and
        (b.actual_closing is null or not exists(select 1 from public.device_shift_reports r join public.device_shift_report_lines l on l.report_id=r.id
          where r.shift_id=shift.id and l.balance_type_id=b.balance_type_id))) then
      raise exception 'This legacy shift cannot be reopened until every report line and closing balance is linked';
    end if;
    select jsonb_agg(jsonb_build_object('balance_type_id',b.balance_type_id,'expected_closing',b.expected_closing,
      'actual_closing',b.actual_closing,'reviewed_by',b.closing_reviewed_by,'reviewed_at',b.closing_reviewed_at,'review_note',b.closing_review_note))
      into previous_review from public.device_shift_balances b where b.shift_id=shift.id;
    update public.device_shifts set status='closing_review' where id=shift.id;
    update public.device_shift_balances set expected_closing=null,closing_reviewed_by=null,closing_reviewed_at=null,closing_review_note='' where shift_id=shift.id;
    perform public.device_audit(line.company_id,shift.id,shift.cashier_id,'device.shift_review_reopened',
      jsonb_build_object('line_id',line.id,'reason',trim(p_reason),'previous_review',previous_review));
  end if;
  insert into public.device_report_corrections(company_id,line_id,previous_amount,corrected_amount,reason,author_id)
    values(line.company_id,line.id,old_amount,p_amount,trim(p_reason),auth.uid());
  perform public.device_audit(line.company_id,shift.id,shift.cashier_id,'device.report_corrected',
    jsonb_build_object('line_id',line.id,'label',line.label,'before',old_amount::text,'after',p_amount::text,'reason',trim(p_reason)));
end $$;
-- END 202612180016_guard_shift_review.sql

-- BEGIN 202612180017_meaningful_shift_review.sql
-- Strengthen per-balance explanations without changing existing records.
do $$ begin
  if pg_catalog.to_regprocedure('public.review_device_shift_v2(uuid,text,jsonb,boolean)') is null
     or pg_catalog.to_regprocedure('public.shift_exclusion_status(uuid[])') is null then
    raise exception 'Apply migration 202612180016 before this shift review update';
  end if;
end $$;

create or replace function public.review_device_shift_v2(p_shift uuid,p_note text,p_reviews jsonb,p_exclusions_ack boolean)
returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; b public.device_shift_balances%rowtype;
  reported numeric; received numeric; expected numeric; actual numeric; entry jsonb;
  expected_text text; actual_text text; explanation text; has_exclusions boolean; balance_count integer;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or public.app_role()<>'company_admin' or not public.app_entitled(s.company_id)
    or s.status not in ('handover_review','closing_review') then raise exception 'Cannot review shift'; end if;
  if jsonb_typeof(p_reviews) is distinct from 'object' or length(coalesce(p_note,''))>500 then
    raise exception 'Invalid shift review';
  end if;

  -- Serialize with transfer responses, amount corrections, and report corrections.
  perform 1 from public.allocations a where a.device_shift_id=s.id order by a.id for update;
  perform 1 from public.device_shift_report_lines l join public.device_shift_reports r on r.id=l.report_id
    where r.shift_id=s.id order by l.id for update of l;
  select count(*) into balance_count from public.device_shift_balances where shift_id=s.id;
  if balance_count=0 or (select count(*) from jsonb_object_keys(p_reviews))<>balance_count then
    raise exception 'Review every balance type and refresh the shift';
  end if;
  select exists(select 1 from public.allocations a where a.device_shift_id=s.id and
    coalesce((select e.excluded from public.reconciliation_exclusion_events e
      where e.company_id=s.company_id and e.target_kind='allocation' and e.target_id=a.id order by e.id desc limit 1),false))
    into has_exclusions;
  if has_exclusions and p_exclusions_ack is distinct from true then
    raise exception 'Acknowledge excluded transfers before approving';
  end if;

  for b in select * from public.device_shift_balances where shift_id=s.id order by balance_type_id for update loop
    entry := p_reviews->b.balance_type_id::text;
    if jsonb_typeof(entry) is distinct from 'object' or jsonb_typeof(entry->'note') is distinct from 'string' then raise exception 'Review every balance type and refresh the shift'; end if;
    if s.status='handover_review' then
      expected := b.previous_closing; actual := b.opening_amount;
    else
      select coalesce((select c.corrected_amount from public.device_report_corrections c where c.line_id=l.id order by c.created_at desc,c.id desc limit 1),l.amount)
        into reported from public.device_shift_reports r join public.device_shift_report_lines l on l.report_id=r.id
        where r.shift_id=s.id and l.balance_type_id=b.balance_type_id;
      select coalesce(sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount)),0)
        into received from public.allocations a where a.device_shift_id=s.id and a.balance_type_id=b.balance_type_id
          and (exists(select 1 from public.acknowledgements k where k.allocation_id=a.id and k.status='received')
            or (not exists(select 1 from public.acknowledgements k where k.allocation_id=a.id) and
              (select tr.status from public.transfer_responses tr where tr.allocation_id=a.id order by tr.created_at desc,tr.id desc limit 1)='confirmed'));
      if reported is null or b.actual_closing is null then
        raise exception 'Reconciliation is unavailable for a balance type; link the report and closing before approving';
      end if;
      expected := b.opening_amount+received-reported; actual := b.actual_closing;
      if coalesce(entry->>'opening','') !~ '^[0-9]+(\.[0-9]{1,2})?$'
        or coalesce(entry->>'received','') !~ '^[0-9]+(\.[0-9]{1,2})?$'
        or coalesce(entry->>'reported','') !~ '^[0-9]+(\.[0-9]{1,2})?$'
        or b.opening_amount is distinct from (entry->>'opening')::numeric
        or received is distinct from (entry->>'received')::numeric
        or reported is distinct from (entry->>'reported')::numeric then
        raise exception 'Shift figures changed; refresh and review them again';
      end if;
    end if;
    expected_text := entry->>'expected'; actual_text := entry->>'actual';
    if (expected_text is not null and expected_text !~ '^-?[0-9]+(\.[0-9]{1,2})?$')
      or actual_text is null or actual_text !~ '^-?[0-9]+(\.[0-9]{1,2})?$'
      or expected is distinct from expected_text::numeric or actual is distinct from actual_text::numeric then
      raise exception 'Shift figures changed; refresh and review them again';
    end if;
    explanation := trim(coalesce(entry->>'note',''));
    if length(explanation)>500 or ((expected is null or expected<>actual) and
      (char_length(regexp_replace(explanation, '[[:space:]]+', ' ', 'g'))<12 or
       (select count(*) from regexp_split_to_table(explanation, '[[:space:]]+') as word where word ~ '[[:alnum:]]')<2)) then
      raise exception 'A separate review note of at least 12 characters and two words is required for each balance difference';
    end if;
    if s.status='handover_review' then
      update public.device_shift_balances set opening_reviewed_by=auth.uid(),opening_reviewed_at=now(),
        opening_review_note=case when explanation<>'' then explanation else trim(coalesce(p_note,'')) end where id=b.id;
    else
      update public.device_shift_balances set expected_closing=expected,closing_reviewed_by=auth.uid(),closing_reviewed_at=now(),
        closing_review_note=case when explanation<>'' then explanation else trim(coalesce(p_note,'')) end where id=b.id;
    end if;
  end loop;
  update public.device_shifts set status=case when s.status='handover_review' then 'open' else 'closed' end where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.shift_reviewed',
    jsonb_build_object('stage',s.status,'note',trim(coalesce(p_note,'')),'balance_reviews',p_reviews,'excluded_transfers_acknowledged',has_exclusions));
end $$;
revoke all on function public.review_device_shift_v2(uuid,text,jsonb,boolean) from public;
grant execute on function public.review_device_shift_v2(uuid,text,jsonb,boolean) to authenticated;

-- The UI fails closed until this capability is installed.
create or replace function public.shift_review_capability_v3() returns boolean
language sql stable security definer set search_path='' as $$
  select public.app_role()='company_admin' and public.app_company_id() is not null
$$;
revoke all on function public.shift_review_capability_v3() from public;
grant execute on function public.shift_review_capability_v3() to authenticated;
-- END 202612180017_meaningful_shift_review.sql

commit;
