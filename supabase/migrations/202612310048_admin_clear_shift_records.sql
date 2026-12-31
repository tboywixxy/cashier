-- Full, scoped resets with an immutable snapshot and an explicit resubmission link.
begin;

create table public.admin_report_clears (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  cleared_by uuid not null references public.profiles(id),
  stage text not null check (stage in ('cashier', 'confirmer', 'telecel', 'customer-care')),
  business_date date not null,
  period text not null check (period in ('morning', 'night')),
  person_id uuid references public.profiles(id),
  shift_id uuid references public.device_shifts(id),
  slot_seat smallint check (slot_seat in (1, 2)),
  snapshot jsonb not null,
  transaction_id bigint not null default txid_current(),
  created_at timestamptz not null default now()
);
alter table public.admin_report_clears enable row level security;
create policy admin_report_clears_read on public.admin_report_clears for select to authenticated
  using (company_id = public.app_company_id() and public.app_role() = 'company_admin' and public.app_account_enabled());
create policy account_must_be_enabled on public.admin_report_clears as restrictive for all to authenticated
  using ((select public.app_account_enabled())) with check ((select public.app_account_enabled()));
revoke all on public.admin_report_clears from public, anon, authenticated, service_role;
grant select on public.admin_report_clears to authenticated, service_role;
create trigger admin_report_clears_immutable before update or delete on public.admin_report_clears
  for each row execute function public.reject_audit_mutation();

-- A financial deletion is allowed only for the exact archived row, by the admin
-- running the reset, within that reset's transaction. Updates remain forbidden.
create or replace function public.reject_financial_mutation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' and tg_table_schema = 'public'
    and public.app_role() = 'company_admin' and public.app_account_enabled()
    and exists (
      select 1 from public.admin_report_clears c
      where c.id::text = current_setting('app.report_clear_id', true)
        and c.company_id = public.app_company_id() and c.cleared_by = auth.uid()
        and c.transaction_id = txid_current()
        and (c.snapshot -> tg_table_name) @> jsonb_build_array(to_jsonb(old))
    ) then return old;
  end if;
  raise exception 'Submitted financial entries are immutable; add a correction';
end $$;

create function public.report_clear_snapshot_internal(
  p_date date, p_period text, p_stage text, p_person uuid, p_shift uuid, p_seat integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); result jsonb; s public.device_shifts%rowtype;
begin
  if public.app_role() is distinct from 'company_admin' or company is null or auth.uid() is null
    or not public.app_account_enabled() or not public.app_entitled(company) then raise exception 'Not allowed'; end if;
  if p_date is null or p_period is null or p_period not in ('morning', 'night')
    or p_stage is null or p_stage not in ('cashier', 'confirmer', 'telecel', 'customer-care') then raise exception 'Invalid report selection'; end if;
  if p_stage = 'cashier' then
    select * into s from public.device_shifts where id = p_shift and company_id = company and business_date = p_date and period = p_period;
    if not found or s.cashier_id is distinct from p_person then raise exception 'Report selection changed. Refresh and try again.'; end if;
  else
    if p_shift is not null or p_person is null or not exists (
      select 1 from public.profiles where id = p_person and company_id = company
        and role = case when p_stage = 'customer-care' then 'customer_care' else 'confirmer' end
    ) then raise exception 'Invalid report selection'; end if;
  end if;
  if p_stage in ('telecel', 'customer-care') and (p_seat is null or p_seat not in (1, 2) or (p_stage = 'telecel' and p_seat <> 1)) then
    raise exception 'Invalid report selection';
  end if;

  with selected_fundings as (
    select f.* from public.fundings f where p_stage = 'confirmer' and f.company_id = company
      and f.confirmer_id = p_person and f.business_date = p_date and f.period = p_period
  ), selected_allocations as (
    select a.* from public.allocations a join public.device_shifts d on d.id = a.device_shift_id
    where a.company_id = company and a.business_date = p_date and d.period = p_period
      and ((p_stage = 'cashier' and d.id = p_shift) or (p_stage = 'confirmer' and a.created_by = p_person))
  ), selected_receipts as (
    select r.* from public.receipts r where r.company_id = company and r.funding_id in (select id from selected_fundings)
  ), selected_responses as (
    select r.* from public.transfer_responses r where r.company_id = company
      and (r.funding_id in (select id from selected_fundings) or r.allocation_id in (select id from selected_allocations))
  ), selected_device_reports as (
    select r.* from public.device_shift_reports r where p_stage = 'cashier' and r.company_id = company and r.shift_id = p_shift
  ), selected_device_lines as (
    select l.* from public.device_shift_report_lines l where l.company_id = company and l.report_id in (select id from selected_device_reports)
  ), selected_snapshots as (
    select b.* from public.balance_snapshots b where p_stage = 'confirmer' and b.company_id = company
      and b.confirmer_id = p_person and b.business_date = p_date and b.period = p_period
  )
  select jsonb_build_object(
    'fundings', coalesce((select jsonb_agg(to_jsonb(r) order by id) from selected_fundings r), '[]'),
    'allocations', coalesce((select jsonb_agg(to_jsonb(r) order by id) from selected_allocations r), '[]'),
    'receipts', coalesce((select jsonb_agg(to_jsonb(r) order by id) from selected_receipts r), '[]'),
    'transfer_responses', coalesce((select jsonb_agg(to_jsonb(r) order by id) from selected_responses r), '[]'),
    'device_shift_reports', coalesce((select jsonb_agg(to_jsonb(r) order by id) from selected_device_reports r), '[]'),
    'device_shift_report_lines', coalesce((select jsonb_agg(to_jsonb(r) order by id) from selected_device_lines r), '[]'),
    'balance_snapshots', coalesce((select jsonb_agg(to_jsonb(r) order by id) from selected_snapshots r), '[]'),
    'acknowledgements', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.acknowledgements r where company_id = company and allocation_id in (select id from selected_allocations)), '[]'),
    'funding_requests', coalesce((select jsonb_agg(to_jsonb(r) order by actor_id,request_id) from public.funding_requests r where company_id = company and funding_id in (select id from selected_fundings)), '[]'),
    'allocation_requests', coalesce((select jsonb_agg(to_jsonb(r) order by actor_id,request_id) from public.allocation_requests r where company_id = company and allocation_id in (select id from selected_allocations)), '[]'),
    'transfer_problem_reviews', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.transfer_problem_reviews r where company_id = company and response_id in (select id from selected_responses)), '[]'),
    'corrections', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.corrections r where company_id = company and (
      (target_kind = 'funding' and target_id in (select id from selected_fundings)) or
      (target_kind = 'allocation' and target_id in (select id from selected_allocations)) or
      (target_kind = 'receipt' and target_id in (select id from selected_receipts)) or
      (target_kind = 'balance_snapshot' and target_id in (select id from selected_snapshots))
    )), '[]'),
    'reconciliation_exclusion_events', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.reconciliation_exclusion_events r where company_id = company and (
      (target_kind = 'funding' and target_id in (select id from selected_fundings)) or
      (target_kind = 'allocation' and target_id in (select id from selected_allocations))
    )), '[]'),
    'device_report_corrections', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.device_report_corrections r where company_id = company and line_id in (select id from selected_device_lines)), '[]'),
    'device_shifts', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.device_shifts r where p_stage = 'cashier' and company_id = company and id = p_shift), '[]'),
    'device_shift_balances', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.device_shift_balances r where p_stage = 'cashier' and company_id = company and shift_id = p_shift), '[]'),
    'device_shift_movements', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.device_shift_movements r where p_stage = 'cashier' and company_id = company and shift_id = p_shift), '[]'),
    'cashier_wallet_entries', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.cashier_wallet_entries r where p_stage = 'cashier' and company_id = company and shift_id = p_shift), '[]'),
    'staff_daily_money_reports', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.staff_daily_money_reports r where company_id = company and business_date = p_date and period = p_period and (
      (p_stage = 'cashier' and shift_id = p_shift) or (p_stage = 'confirmer' and actor_id = p_person and shift_id is null)
    )), '[]'),
    'reported_shift_balances', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.reported_shift_balances r where company_id = company and business_date = p_date and period = p_period and (
      (p_stage = 'cashier' and actor_id = p_person and device_id = s.device_id) or (p_stage = 'confirmer' and actor_id = p_person)
    )), '[]'),
    'accepted_report_differences', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.accepted_report_differences r where company_id = company and business_date = p_date and period = p_period and stage = p_stage and (
      (p_stage = 'cashier' and shift_id = p_shift) or (p_stage = 'confirmer' and person_id = p_person)
    )), '[]'),
    'struck_report_rows', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.struck_report_rows r where company_id = company and business_date = p_date and period = p_period and stage = p_stage and (
      (p_stage = 'cashier' and shift_id = p_shift) or (p_stage = 'confirmer' and person_id = p_person)
    )), '[]'),
    'boss_remittance_reports', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.boss_remittance_reports r where company_id = company and business_date = p_date and period = p_period
      and actor_id = p_person and slot_seat = p_seat and (
        (p_stage = 'telecel' and reporter_role = 'confirmer' and channel = 'telecel') or
        (p_stage = 'customer-care' and reporter_role = 'customer_care' and channel = 'mtn')
      )), '[]')
  ) into result;
  return result;
end $$;
revoke all on function public.report_clear_snapshot_internal(date,text,text,uuid,uuid,integer) from public, anon, authenticated, service_role;

create function public.preview_report_clear(p_date date, p_period text, p_stage text, p_person uuid, p_shift uuid default null, p_seat integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare snapshot jsonb; counts jsonb;
begin
  snapshot := public.report_clear_snapshot_internal(p_date,p_period,p_stage,p_person,p_shift,p_seat);
  select jsonb_object_agg(key, jsonb_array_length(value)) into counts from jsonb_each(snapshot);
  return jsonb_build_object('version', md5(snapshot::text), 'counts', counts);
end $$;
revoke all on function public.preview_report_clear(date,text,text,uuid,uuid,integer) from public, anon;
grant execute on function public.preview_report_clear(date,text,text,uuid,uuid,integer) to authenticated;

create function public.admin_clear_report_records(p_date date, p_period text, p_stage text, p_person uuid, p_shift uuid, p_seat integer, p_version text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); snapshot jsonb; clear_id uuid; table_name text;
begin
  if public.app_role() is distinct from 'company_admin' or company is null or not public.app_account_enabled() then raise exception 'Not allowed'; end if;
  perform pg_advisory_xact_lock(hashtextextended(company::text,48));
  -- Serialize the snapshot and deletion with staff submissions and admin edits.
  lock table public.device_shifts, public.fundings, public.allocations, public.receipts,
    public.acknowledgements, public.funding_requests, public.allocation_requests,
    public.transfer_responses, public.transfer_problem_reviews, public.corrections,
    public.reconciliation_exclusion_events, public.balance_snapshots, public.device_shift_balances,
    public.device_shift_movements, public.device_shift_reports, public.device_shift_report_lines,
    public.device_report_corrections, public.cashier_wallet_entries, public.staff_daily_money_reports,
    public.reported_shift_balances, public.accepted_report_differences, public.struck_report_rows,
    public.boss_remittance_reports in share row exclusive mode;
  snapshot := public.report_clear_snapshot_internal(p_date,p_period,p_stage,p_person,p_shift,p_seat);
  if p_version is null or md5(snapshot::text) <> p_version then raise exception 'Records changed. Review the clear confirmation again.'; end if;
  if not exists(select 1 from jsonb_each(snapshot) where key <> 'device_shifts' and jsonb_array_length(value) > 0)
    and not exists(select 1 from jsonb_array_elements(snapshot->'device_shifts') r where r->>'cashier_id' is not null) then
    raise exception 'There are no records to clear';
  end if;
  insert into public.admin_report_clears(company_id,cleared_by,stage,business_date,period,person_id,shift_id,slot_seat,snapshot)
    values(company,auth.uid(),p_stage,p_date,p_period,p_person,p_shift,p_seat,snapshot) returning id into clear_id;
  perform set_config('app.report_clear_id',clear_id::text,true);
  -- Delete children first; request tables have composite keys rather than an id.
  delete from public.funding_requests where company_id = company and funding_id in (select (r->>'id')::uuid from jsonb_array_elements(snapshot->'fundings') r);
  delete from public.allocation_requests where company_id = company and allocation_id in (select (r->>'id')::uuid from jsonb_array_elements(snapshot->'allocations') r);
  foreach table_name in array array['transfer_problem_reviews','transfer_responses','corrections','reconciliation_exclusion_events',
    'acknowledgements','receipts','device_report_corrections','device_shift_report_lines','device_shift_reports',
    'staff_daily_money_reports','reported_shift_balances','cashier_wallet_entries','device_shift_movements',
    'device_shift_balances','accepted_report_differences','struck_report_rows','allocations','fundings','balance_snapshots','boss_remittance_reports'] loop
    execute format('delete from public.%I where company_id = $1 and id::text in (select r->>''id'' from jsonb_array_elements($2) r)',table_name)
      using company, snapshot->table_name;
  end loop;
  if p_stage = 'cashier' then
    -- Keep the empty shift identity so later shifts retain their existing links.
    update public.device_shifts set cashier_id = null, status = 'assigned', started_at = null, ended_at = null, assigned_by = auth.uid()
      where company_id = company and id = p_shift;
  end if;
  perform set_config('app.report_clear_id','',true);
  insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
    values(company,auth.uid(),p_person,'admin.report_cleared',clear_id,jsonb_build_object('business_date',p_date,'period',p_period,'stage',p_stage,'shift_id',p_shift,'slot_seat',p_seat));
  return clear_id;
end $$;
revoke all on function public.admin_clear_report_records(date,text,text,uuid,uuid,integer,text) from public, anon;
grant execute on function public.admin_clear_report_records(date,text,text,uuid,uuid,integer,text) to authenticated;

-- Quick forms save the whole submission atomically and share the reset lock.
-- Only the server's service role can call these; the server verifies the passcode.
create function public.report_submission_date_internal(p_company uuid,p_stage text,p_period text,p_device uuid,p_slot text,p_clear uuid)
returns date language plpgsql security definer set search_path = '' as $$
declare c public.admin_report_clears%rowtype;
begin
  if p_clear is null then return public.company_business_today(p_company); end if;
  select * into c from public.admin_report_clears where id = p_clear and company_id = p_company and stage = p_stage and period = p_period;
  if not found then raise exception 'Invalid resubmission link'; end if;
  if p_stage = 'cashier' and not exists(select 1 from public.device_shifts where id = c.shift_id and device_id = p_device and company_id = p_company) then
    raise exception 'Choose the device from the cleared report';
  end if;
  if p_stage in ('telecel','customer-care') and not exists(select 1 from jsonb_array_elements(c.snapshot->'boss_remittance_reports') r where r->>'report_slot' = p_slot) then
    raise exception 'Choose a report time from the cleared report';
  end if;
  return c.business_date;
end $$;
revoke all on function public.report_submission_date_internal(uuid,text,text,uuid,text,uuid) from public,anon,authenticated,service_role;

create function public.submit_quick_cashier_report(p_company uuid,p_actor uuid,p_device uuid,p_period text,p_lines jsonb,p_clear uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare d date; s public.device_shifts%rowtype; prior_id uuid; line jsonb; report_id uuid; actor_name text;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company::text,48));
  if p_period is null or p_period not in ('morning','night') or not public.app_entitled(p_company)
    or not exists(select 1 from public.profiles where id = p_actor and company_id = p_company and role = 'cashier' and active)
    or not exists(select 1 from public.devices where id = p_device and company_id = p_company and active) then raise exception 'Invalid report selection'; end if;
  d := public.report_submission_date_internal(p_company,'cashier',p_period,p_device,null,p_clear);
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0
    or jsonb_array_length(p_lines) <> (select count(*) from public.balance_types where company_id = p_company and active)
    or (select count(distinct r->>'balance_type_id') from jsonb_array_elements(p_lines) r) <> jsonb_array_length(p_lines)
    or exists(select 1 from jsonb_array_elements(p_lines) r where not exists(select 1 from public.balance_types where id = (r->>'balance_type_id')::uuid and company_id = p_company and active)) then
    raise exception 'Enter all active money types'; end if;
  select full_name into actor_name from public.profiles where id = p_actor;
  select * into s from public.device_shifts where company_id = p_company and device_id = p_device and business_date = d and period = p_period for update;
  if found then
    if s.cashier_id is not null and s.cashier_id <> p_actor then raise exception 'This device and shift has already been submitted by another cashier.'; end if;
    update public.device_shifts set cashier_id = p_actor,status = 'finished',started_at = now(),ended_at = now() where id = s.id;
  else
    select id into prior_id from public.device_shifts where company_id = p_company and device_id = p_device
      and (business_date < d or (business_date = d and period = 'morning' and p_period = 'night'))
      order by business_date desc,period desc limit 1;
    insert into public.device_shifts(company_id,device_id,cashier_id,business_date,period,status,assigned_by,previous_shift_id,started_at,ended_at)
      values(p_company,p_device,p_actor,d,p_period,'finished',p_actor,prior_id,now(),now()) returning * into s;
  end if;
  for line in select value from jsonb_array_elements(p_lines) loop
    insert into public.device_shift_balances(company_id,shift_id,balance_type_id,opening_amount,opening_reason,actual_closing)
      values(p_company,s.id,(line->>'balance_type_id')::uuid,(line->>'opening')::numeric,'',(line->>'remaining')::numeric)
      on conflict (shift_id,balance_type_id) do update set opening_amount = excluded.opening_amount,actual_closing = excluded.actual_closing;
    insert into public.staff_daily_money_reports(company_id,actor_id,shift_id,period,business_date,balance_type_id,opening,received,spent,remaining)
      values(p_company,p_actor,s.id,p_period,d,(line->>'balance_type_id')::uuid,(line->>'opening')::numeric,(line->>'received')::numeric,(line->>'spent')::numeric,(line->>'remaining')::numeric) returning id into report_id;
    insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
      values(p_company,p_actor,p_actor,'staff.money_reported',report_id,line || jsonb_build_object('actor_name',actor_name,'business_date',d,'shift_id',s.id,'period',p_period,'clear_id',p_clear));
  end loop;
  return s.id;
end $$;
revoke all on function public.submit_quick_cashier_report(uuid,uuid,uuid,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.submit_quick_cashier_report(uuid,uuid,uuid,text,jsonb,uuid) to service_role;

create function public.submit_quick_confirmer_report(p_company uuid,p_actor uuid,p_period text,p_lines jsonb,p_transfers jsonb,p_clear uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare d date; line jsonb; report_id uuid; allocation_id uuid; actor_name text; s public.device_shifts%rowtype; prior_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company::text,48));
  if p_period is null or p_period not in ('morning','night') or not public.app_entitled(p_company)
    or not exists(select 1 from public.profiles where id = p_actor and company_id = p_company and role = 'confirmer' and active) then raise exception 'Invalid report selection'; end if;
  d := public.report_submission_date_internal(p_company,'confirmer',p_period,null,null,p_clear);
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0
    or jsonb_array_length(p_lines) <> (select count(*) from public.balance_types where company_id = p_company and active)
    or (select count(distinct r->>'balance_type_id') from jsonb_array_elements(p_lines) r) <> jsonb_array_length(p_lines)
    or exists(select 1 from jsonb_array_elements(p_lines) r where not exists(select 1 from public.balance_types where id = (r->>'balance_type_id')::uuid and company_id = p_company and active)) then
    raise exception 'Enter all active money types'; end if;
  if jsonb_typeof(p_transfers) is distinct from 'array' then raise exception 'Invalid transfers'; end if;
  select full_name into actor_name from public.profiles where id = p_actor;
  for line in select value from jsonb_array_elements(p_lines) loop
    insert into public.staff_daily_money_reports(company_id,actor_id,period,business_date,balance_type_id,opening,received,remaining)
      values(p_company,p_actor,p_period,d,(line->>'balance_type_id')::uuid,(line->>'opening')::numeric,(line->>'received')::numeric,(line->>'remaining')::numeric) returning id into report_id;
    insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
      values(p_company,p_actor,p_actor,'staff.money_reported',report_id,line || jsonb_build_object('actor_name',actor_name,'business_date',d,'period',p_period,'clear_id',p_clear));
  end loop;
  for line in select value from jsonb_array_elements(p_transfers) loop
    if not exists(select 1 from public.devices where id = (line->>'device_id')::uuid and company_id = p_company and active) then raise exception 'Invalid device'; end if;
    select * into s from public.device_shifts where company_id = p_company and device_id = (line->>'device_id')::uuid and business_date = d and period = p_period for update;
    if not found then
      select id into prior_id from public.device_shifts where company_id = p_company and device_id = (line->>'device_id')::uuid
        and (business_date < d or (business_date = d and period = 'morning' and p_period = 'night')) order by business_date desc,period desc limit 1;
      insert into public.device_shifts(company_id,device_id,business_date,period,assigned_by,previous_shift_id)
        values(p_company,(line->>'device_id')::uuid,d,p_period,p_actor,prior_id) returning * into s;
    end if;
    insert into public.allocations(company_id,cashier_id,business_date,device_shift_id,balance_type_id,amount,created_by)
      values(p_company,s.cashier_id,d,s.id,(line->>'balance_type_id')::uuid,(line->>'amount')::numeric,p_actor) returning id into allocation_id;
    insert into public.transfer_responses(company_id,allocation_id,status,actor_id) values(p_company,allocation_id,'recorded',p_actor);
  end loop;
end $$;
revoke all on function public.submit_quick_confirmer_report(uuid,uuid,text,jsonb,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.submit_quick_confirmer_report(uuid,uuid,text,jsonb,jsonb,uuid) to service_role;

create function public.submit_quick_remittance(p_company uuid,p_actor uuid,p_stage text,p_slot text,p_amount numeric,p_notes text,p_clear uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare d date; shift_period text; reporter text; report_channel text; seat integer; existing public.boss_remittance_reports%rowtype; actor_name text; report_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company::text,48));
  if p_slot is null or p_slot not in ('12pm','5pm','5am') or p_stage is null or p_stage not in ('telecel','customer-care')
    or not public.app_entitled(p_company) then raise exception 'Invalid report selection'; end if;
  shift_period := case when p_slot = '5am' then 'night' else 'morning' end;
  reporter := case when p_stage = 'telecel' then 'confirmer' else 'customer_care' end;
  report_channel := case when p_stage = 'telecel' then 'telecel' else 'mtn' end;
  select full_name into actor_name from public.profiles where id = p_actor and company_id = p_company and role = reporter and active;
  if not found then raise exception 'Invalid staff member'; end if;
  d := public.report_submission_date_internal(p_company,p_stage,shift_period,null,p_slot,p_clear);
  select * into existing from public.boss_remittance_reports where company_id = p_company and business_date = d
    and reporter_role = reporter and channel = report_channel and report_slot = p_slot and actor_id = p_actor;
  if p_clear is not null then
    select slot_seat into seat from public.admin_report_clears where id = p_clear;
    if existing.id is not null and existing.slot_seat <> seat then raise exception 'This person already submitted in another staff tab for this time'; end if;
  elsif found then seat := existing.slot_seat;
  else
    select n into seat from generate_series(1,case when p_stage = 'telecel' then 1 else 2 end) n where not exists(
      select 1 from public.boss_remittance_reports r where company_id = p_company and business_date = d and reporter_role = reporter and channel = report_channel and report_slot = p_slot and slot_seat = n
    ) order by n limit 1;
  end if;
  if seat is null or exists(select 1 from public.boss_remittance_reports r where company_id = p_company and business_date = d and reporter_role = reporter and channel = report_channel and report_slot = p_slot and slot_seat = seat and actor_id <> p_actor)
    then raise exception 'This report time has already been submitted. Ask your admin to clear it first.'; end if;
  insert into public.boss_remittance_reports(company_id,actor_id,reporter_role,channel,business_date,period,report_slot,slot_seat,staff_name,amount,notes)
    values(p_company,p_actor,reporter,report_channel,d,shift_period,p_slot,seat,actor_name,p_amount,p_notes)
    on conflict (company_id,business_date,reporter_role,channel,report_slot,actor_id)
    do update set staff_name = excluded.staff_name,amount = excluded.amount,notes = excluded.notes,updated_at = now()
    returning id into report_id;
  insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
    values(p_company,p_actor,p_actor,case when p_stage = 'telecel' then 'confirmer.telecel_reported' else 'customer_care.mtn_reported' end,report_id,
      jsonb_build_object('actor_name',actor_name,'business_date',d,'period',shift_period,'report_slot',p_slot,'slot_seat',seat,'channel',report_channel,'amount',p_amount,'notes',p_notes,'clear_id',p_clear));
  return seat;
end $$;
revoke all on function public.submit_quick_remittance(uuid,uuid,text,text,numeric,text,uuid) from public,anon,authenticated;
grant execute on function public.submit_quick_remittance(uuid,uuid,text,text,numeric,text,uuid) to service_role;

notify pgrst, 'reload schema';
commit;
