-- Simplified transfers: the sender records amounts and before/after wallet readings.
-- New entries count immediately; existing pending/disputed records are not altered.
-- Deploy this migration together with the matching application.
begin;

alter table public.fundings add column recipient_before numeric(20,2), add column recipient_after numeric(20,2);
alter table public.allocations add column recipient_before numeric(20,2), add column recipient_after numeric(20,2);
alter table public.transfer_responses drop constraint transfer_responses_status_check;
alter table public.transfer_responses add constraint transfer_responses_status_check check(status in ('confirmed','disputed','recorded'));

create or replace view public.fundings_app with (security_invoker=true) as
  select id,company_id,confirmer_id,balance_type_id,business_date,amount::text as amount,reference,notes,created_by,created_at,sent_local,sent_at,recipient_before::text,recipient_after::text from public.fundings;
create or replace view public.allocations_app with (security_invoker=true) as
  select id,company_id,cashier_id,balance_type_id,business_date,amount::text as amount,reference,notes,created_by,created_at,device_shift_id,sent_local,sent_at,recipient_before::text,recipient_after::text from public.allocations;

create table public.funding_requests (
  company_id uuid not null references public.companies(id), actor_id uuid not null references public.profiles(id),
  request_id uuid not null, payload jsonb not null, funding_id uuid not null references public.fundings(id),
  created_at timestamptz not null default now(), primary key(actor_id,request_id), unique(funding_id)
);
alter table public.funding_requests enable row level security;
create policy account_must_be_enabled on public.funding_requests as restrictive for all to authenticated
  using ((select public.app_account_enabled())) with check ((select public.app_account_enabled()));
revoke all on public.funding_requests from public, authenticated, anon;
create trigger funding_requests_immutable before update or delete on public.funding_requests
  for each row execute function public.reject_financial_mutation();

-- A distinct recorded status reflects the sender's entry, not recipient confirmation.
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
    select coalesce((select sum(coalesce(c.corrected_amount,x.amount)) from public.receipts x left join lateral (select corrected_amount from public.corrections where target_kind='receipt' and target_id=x.id order by created_at desc,id desc limit 1) c on true where x.company_id=company and x.created_by=auth.uid() and x.balance_type_id=t.id),0)
      + coalesce((select sum(coalesce(c.corrected_amount,f.amount)) from public.fundings f left join lateral (select corrected_amount from public.corrections where target_kind='funding' and target_id=f.id order by created_at desc,id desc limit 1) c on true where f.company_id=company and f.confirmer_id=auth.uid() and f.balance_type_id=t.id and not exists(select 1 from public.receipts where funding_id=f.id) and (select status from public.transfer_responses where funding_id=f.id order by created_at desc,id desc limit 1) in ('confirmed','recorded')),0) as amount
  ) r on true
  left join lateral (select sum(coalesce(c.corrected_amount,x.amount)) as amount from public.allocations x left join lateral (select corrected_amount from public.corrections where target_kind='allocation' and target_id=x.id order by created_at desc,id desc limit 1) c on true where x.company_id=company and x.created_by=auth.uid() and x.balance_type_id=t.id) a on true
  where t.company_id=company;
end $$;

create or replace function public.confirmer_balance_for(p_company uuid,p_confirmer uuid,p_type uuid) returns numeric language sql stable security definer set search_path='' as $$
  select coalesce((select corrected_amount from public.confirmer_initial_corrections where initial_id=i.id order by created_at desc,id desc limit 1),i.amount)
  + coalesce((select sum(coalesce(c.corrected_amount,r.amount)) from public.receipts r left join lateral (select corrected_amount from public.corrections where target_kind='receipt' and target_id=r.id order by created_at desc,id desc limit 1) c on true where r.company_id=p_company and r.created_by=p_confirmer and r.balance_type_id=p_type),0)
  + coalesce((select sum(coalesce(c.corrected_amount,f.amount)) from public.fundings f left join lateral (select corrected_amount from public.corrections where target_kind='funding' and target_id=f.id order by created_at desc,id desc limit 1) c on true where f.company_id=p_company and f.confirmer_id=p_confirmer and f.balance_type_id=p_type and not exists(select 1 from public.receipts where funding_id=f.id) and (select status from public.transfer_responses where funding_id=f.id order by created_at desc,id desc limit 1) in ('confirmed','recorded')),0)
  - coalesce((select sum(coalesce(c.corrected_amount,a.amount)) from public.allocations a left join lateral (select corrected_amount from public.corrections where target_kind='allocation' and target_id=a.id order by created_at desc,id desc limit 1) c on true where a.company_id=p_company and a.created_by=p_confirmer and a.balance_type_id=p_type),0)
  from public.confirmer_initial_balances i where i.company_id=p_company and i.confirmer_id=p_confirmer and i.balance_type_id=p_type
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
    from public.receipts r where r.company_id=company
    union all
    select f.confirmer_id,f.balance_type_id,f.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='funding' and c.target_id=f.id order by c.created_at desc,c.id desc limit 1),f.amount)
    from public.fundings f where f.company_id=company and not exists(select 1 from public.receipts r where r.funding_id=f.id)
      and (select tr.status from public.transfer_responses tr where tr.funding_id=f.id order by tr.created_at desc,tr.id desc limit 1) in ('confirmed','recorded')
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
    from public.receipts r where r.company_id=company and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id=company and e.target_kind='funding' and e.target_id=r.funding_id order by e.id desc limit 1),false)=false
    union all
    select f.confirmer_id,f.balance_type_id,f.business_date,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind='funding' and c.target_id=f.id order by c.created_at desc,c.id desc limit 1),f.amount)
    from public.fundings f where f.company_id=company and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id=company and e.target_kind='funding' and e.target_id=f.id order by e.id desc limit 1),false)=false and not exists(select 1 from public.receipts r where r.funding_id=f.id)
      and (select tr.status from public.transfer_responses tr where tr.funding_id=f.id order by tr.created_at desc,tr.id desc limit 1) in ('confirmed','recorded')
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

create or replace function public.guard_shift_pending_receipts() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status in ('closing_review','closed') and new.status is distinct from old.status and exists (
    select 1 from public.allocations a where a.device_shift_id=new.id
      and not exists(select 1 from public.acknowledgements k where k.allocation_id=a.id and k.status='received')
      and (exists(select 1 from public.acknowledgements k where k.allocation_id=a.id and k.status='difference')
        or coalesce((select r.status from public.transfer_responses r where r.allocation_id=a.id order by r.created_at desc,r.id desc limit 1),'pending') not in ('confirmed','recorded'))
  ) then raise exception 'Resolve all pending or disputed transfers before closing or approving this shift'; end if;
  return new;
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
              (select tr.status from public.transfer_responses tr where tr.allocation_id=a.id order by tr.created_at desc,tr.id desc limit 1) in ('confirmed','recorded')));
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
    from public.receipts r where r.company_id=p_company and r.created_by=p_confirmer and r.balance_type_id=p_type
    union all
    select f.business_date, coalesce((select c.corrected_amount from public.corrections c
      where c.target_kind='funding' and c.target_id=f.id order by c.created_at desc,c.id desc limit 1),f.amount)
    from public.fundings f where f.company_id=p_company and f.confirmer_id=p_confirmer and f.balance_type_id=p_type
      and not exists(select 1 from public.receipts r where r.funding_id=f.id)
      and (select t.status from public.transfer_responses t where t.funding_id=f.id order by t.created_at desc,t.id desc limit 1) in ('confirmed','recorded')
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

create function public.record_simple_funding(p_request uuid,p_confirmer uuid,p_date date,p_type uuid,p_amount numeric,p_before numeric,p_after numeric)
returns uuid language plpgsql security definer set search_path='' as $$
declare company uuid:=public.app_company_id(); actor uuid:=auth.uid(); result uuid; previous public.funding_requests%rowtype;
  request_data jsonb:=jsonb_build_object('confirmer',p_confirmer,'date',p_date,'type',p_type,'amount',p_amount,'before',p_before,'after',p_after);
begin
  if public.app_role()<>'company_admin' or company is null or actor is null or p_request is null or p_date is null or not public.app_entitled(company) then raise exception 'Not allowed'; end if;
  if p_amount is null or p_amount::text in ('NaN','Infinity','-Infinity') or p_amount<=0 or p_amount<>round(p_amount,2) or p_amount>=1000000000000000000
    or p_before is null or p_before::text in ('NaN','Infinity','-Infinity') or p_before<0 or p_before<>round(p_before,2) or p_before>=1000000000000000000
    or p_after is null or p_after::text in ('NaN','Infinity','-Infinity') or p_after<0 or p_after<>round(p_after,2) or p_after>=1000000000000000000 then raise exception 'Enter valid amounts'; end if;
  if not exists(select 1 from public.balance_types where id=p_type and company_id=company and active and lower(trim(name)) in ('naira','voda','mtn')) then raise exception 'Choose Naira, Voda or MTN'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text || p_request::text,4));
  select * into previous from public.funding_requests where actor_id=actor and request_id=p_request;
  if found then
    if previous.company_id<>company or previous.payload is distinct from request_data then raise exception 'This submission was already used with different details'; end if;
    return previous.funding_id;
  end if;
  insert into public.fundings(company_id,confirmer_id,balance_type_id,business_date,amount,created_by,recipient_before,recipient_after)
    values(company,p_confirmer,p_type,p_date,p_amount,actor,p_before,p_after) returning id into result;
  insert into public.transfer_responses(company_id,funding_id,status,actor_id) values(company,result,'recorded',actor);
  insert into public.funding_requests(company_id,actor_id,request_id,payload,funding_id) values(company,actor,p_request,request_data,result);
  return result;
end $$;
revoke all on function public.record_simple_funding(uuid,uuid,date,uuid,numeric,numeric,numeric) from public,anon;
grant execute on function public.record_simple_funding(uuid,uuid,date,uuid,numeric,numeric,numeric) to authenticated;

create function public.record_simple_allocation(p_request uuid,p_assignment uuid,p_date date,p_type uuid,p_amount numeric,p_before numeric,p_after numeric)
returns uuid language plpgsql security definer set search_path='' as $$
declare company uuid:=public.app_company_id(); actor uuid:=auth.uid(); shift_id uuid; shift_row public.device_shifts%rowtype;
  result uuid; previous public.allocation_requests%rowtype;
  request_data jsonb:=jsonb_build_object('assignment',p_assignment,'date',p_date,'type',p_type,'amount',p_amount,'before',p_before,'after',p_after);
begin
  if public.app_role()<>'confirmer' or company is null or actor is null or p_request is null or p_date is null or not public.app_entitled(company) then raise exception 'Not allowed'; end if;
  if p_amount is null or p_amount::text in ('NaN','Infinity','-Infinity') or p_amount<=0 or p_amount<>round(p_amount,2) or p_amount>=1000000000000000000
    or p_before is null or p_before::text in ('NaN','Infinity','-Infinity') or p_before<0 or p_before<>round(p_before,2) or p_before>=1000000000000000000
    or p_after is null or p_after::text in ('NaN','Infinity','-Infinity') or p_after<0 or p_after<>round(p_after,2) or p_after>=1000000000000000000 then raise exception 'Enter valid amounts'; end if;
  if not exists(select 1 from public.balance_types where id=p_type and company_id=company and active and lower(trim(name)) in ('naira','voda','mtn')) then raise exception 'Choose Naira, Voda or MTN'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text || p_request::text,3));
  select * into previous from public.allocation_requests where actor_id=actor and request_id=p_request;
  if found then
    if previous.company_id<>company or previous.payload is distinct from request_data then raise exception 'This submission was already used with different details'; end if;
    return previous.allocation_id;
  end if;
  shift_id:=public.ensure_assigned_device_shift(p_assignment,p_date);
  select * into shift_row from public.device_shifts where id=shift_id;
  if shift_row.status not in ('assigned','handover_review','open') then raise exception 'This shift is closed to allocations'; end if;
  insert into public.allocations(company_id,cashier_id,business_date,device_shift_id,balance_type_id,amount,created_by,recipient_before,recipient_after)
    values(shift_row.company_id,shift_row.cashier_id,p_date,shift_id,p_type,p_amount,actor,p_before,p_after) returning id into result;
  insert into public.transfer_responses(company_id,allocation_id,status,actor_id) values(company,result,'recorded',actor);
  insert into public.allocation_requests(company_id,actor_id,request_id,payload,allocation_id) values(company,actor,p_request,request_data,result);
  return result;
end $$;
revoke all on function public.record_simple_allocation(uuid,uuid,date,uuid,numeric,numeric,numeric) from public,anon;
grant execute on function public.record_simple_allocation(uuid,uuid,date,uuid,numeric,numeric,numeric) to authenticated;

-- Old entry points cannot create transfers without the required readings.
revoke insert on public.fundings from authenticated;
revoke execute on function public.record_assigned_allocation_v2(uuid,uuid,date,timestamp without time zone,uuid,numeric,text,text) from authenticated;
-- Recorded transfers count immediately, so changing them must not bypass balance checks.
create or replace function public.guard_transfer_correction() returns trigger language plpgsql security definer set search_path='' as $$
declare response public.transfer_responses%rowtype; owner_id uuid; company uuid; type_id uuid; prior numeric; remaining numeric;
begin
  if new.target_kind not in ('funding','allocation','receipt') then return new; end if;
  if new.target_kind in ('funding','allocation') and new.corrected_amount <= 0 then raise exception 'Transfer amount must remain positive'; end if;
  if new.target_kind='receipt' then
    select company_id,created_by,balance_type_id,amount into company,owner_id,type_id,prior from public.receipts where id=new.target_id for update;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || owner_id::text || type_id::text,2));
    select coalesce((select corrected_amount from public.corrections where target_kind='receipt' and target_id=new.target_id order by created_at desc,id desc limit 1),prior) into prior;
    if new.corrected_amount<prior and (public.confirmer_balance_for(company,owner_id,type_id) is null or public.confirmer_balance_for(company,owner_id,type_id)<prior-new.corrected_amount) then raise exception 'Insufficient available balance for correction'; end if;
    return new;
  end if;
  if new.target_kind='funding' then
    select company_id,confirmer_id,balance_type_id,amount into company,owner_id,type_id,prior from public.fundings where id=new.target_id for update;
    select * into response from public.transfer_responses where funding_id=new.target_id order by created_at desc,id desc limit 1;
    if exists(select 1 from public.receipts where funding_id=new.target_id) then raise exception 'Confirmed transfers cannot be changed'; end if;
  else
    select company_id,created_by,balance_type_id,amount into company,owner_id,type_id,prior from public.allocations where id=new.target_id for update;
    select * into response from public.transfer_responses where allocation_id=new.target_id order by created_at desc,id desc limit 1;
    if exists(select 1 from public.acknowledgements where allocation_id=new.target_id) then raise exception 'Confirmed transfers cannot be changed'; end if;
  end if;
  if response.id is not null and (
    response.status in ('confirmed','recorded')
    or exists(select 1 from public.transfer_problem_reviews where response_id=response.id)
    or (public.app_role()<>'company_admin' and not (new.target_kind='allocation' and public.app_role()='confirmer' and owner_id=auth.uid() and response.status='disputed'))
  ) then raise exception 'Confirmed or reviewed transfers cannot be changed'; end if;
  if new.target_kind='allocation' then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || owner_id::text || type_id::text,2));
    select coalesce((select corrected_amount from public.corrections where target_kind='allocation' and target_id=new.target_id order by created_at desc,id desc limit 1),prior) into prior;
    if new.corrected_amount>prior then
      remaining := public.confirmer_balance_for(company,owner_id,type_id);
      if remaining is null or remaining<new.corrected_amount-prior then raise exception 'Insufficient available balance for correction'; end if;
    end if;
  end if;
  return new;
end $$;

notify pgrst, 'reload schema';
commit;
