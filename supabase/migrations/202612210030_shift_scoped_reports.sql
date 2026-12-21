-- Separate boss notes, confirmer reports, and cashier totals by shift (morning: 8am-5pm, night: 5pm-8am)
-- and include the shift in activity logs.
begin;

-- 1. Track shift period on boss-to-confirmer notes (fundings).
alter table public.fundings
  add column if not exists period text not null default 'morning'
  check (period in ('morning', 'night'));

create or replace view public.fundings_app with (security_invoker = true) as
  select id, company_id, confirmer_id, balance_type_id, business_date, amount::text as amount,
    reference, notes, created_by, created_at, sent_local, sent_at, recipient_before::text, recipient_after::text, period
  from public.fundings;

drop function if exists public.record_simple_funding(uuid, uuid, date, uuid, numeric, numeric, numeric);
create or replace function public.record_simple_funding(
  p_request uuid,
  p_confirmer uuid,
  p_date date,
  p_type uuid,
  p_amount numeric,
  p_before numeric,
  p_after numeric,
  p_period text default 'morning'
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid(); result uuid; previous public.funding_requests%rowtype;
  shift_period text := coalesce(nullif(trim(p_period), ''), 'morning');
  request_data jsonb := jsonb_build_object(
    'confirmer', p_confirmer, 'date', p_date, 'period', shift_period,
    'type', p_type, 'amount', p_amount, 'before', p_before, 'after', p_after
  );
begin
  if public.app_role() <> 'company_admin' or company is null or actor is null or p_request is null or p_date is null or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if shift_period not in ('morning', 'night') then
    raise exception 'Choose Morning or Night shift';
  end if;
  if p_amount is null or p_amount::text in ('NaN', 'Infinity', '-Infinity') or p_amount <= 0 or p_amount <> round(p_amount, 2) or p_amount >= 1000000000000000000
    or (p_before is not null and (p_before::text in ('NaN', 'Infinity', '-Infinity') or p_before < 0 or p_before <> round(p_before, 2) or p_before >= 1000000000000000000))
    or (p_after is not null and (p_after::text in ('NaN', 'Infinity', '-Infinity') or p_after < 0 or p_after <> round(p_after, 2) or p_after >= 1000000000000000000)) then
    raise exception 'Enter valid amounts';
  end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company and active and lower(trim(name)) in ('naira', 'voda', 'mtn')) then
    raise exception 'Choose Naira, Voda or MTN';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text || p_request::text, 4));
  select * into previous from public.funding_requests where actor_id = actor and request_id = p_request;
  if found then
    if previous.company_id <> company or previous.payload is distinct from request_data then
      raise exception 'This submission was already used with different details';
    end if;
    return previous.funding_id;
  end if;
  insert into public.fundings(company_id, confirmer_id, balance_type_id, business_date, period, amount, created_by, recipient_before, recipient_after)
    values(company, p_confirmer, p_type, p_date, shift_period, p_amount, actor, p_before, p_after) returning id into result;
  insert into public.transfer_responses(company_id, funding_id, status, actor_id) values(company, result, 'recorded', actor);
  insert into public.funding_requests(company_id, actor_id, request_id, payload, funding_id) values(company, actor, p_request, request_data, result);
  return result;
end $$;
revoke all on function public.record_simple_funding(uuid, uuid, date, uuid, numeric, numeric, numeric, text) from public, anon;
grant execute on function public.record_simple_funding(uuid, uuid, date, uuid, numeric, numeric, numeric, text) to authenticated;

-- 2. Track shift period on staff daily money reports (so confirmer morning & night reports stay separate).
alter table public.staff_daily_money_reports
  add column if not exists period text not null default 'morning'
  check (period in ('morning', 'night'));

-- Backfill existing cashier shift reports with their shift's period (temporarily bypassing immutability trigger).
alter table public.staff_daily_money_reports disable trigger staff_money_report_immutable;
update public.staff_daily_money_reports r
set period = s.period
from public.device_shifts s
where r.shift_id = s.id and r.period is distinct from s.period;
alter table public.staff_daily_money_reports enable trigger staff_money_report_immutable;

create index if not exists staff_money_report_period_latest
  on public.staff_daily_money_reports(company_id, business_date, actor_id, shift_id, period, balance_type_id, created_at desc, id desc);

drop function if exists public.record_staff_daily_money(date, uuid, uuid, numeric, numeric);
create or replace function public.record_staff_daily_money(
  p_date date,
  p_shift uuid,
  p_type uuid,
  p_received numeric,
  p_remaining numeric,
  p_period text default 'morning'
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid(); role_name text := public.app_role();
  result uuid; s public.device_shifts%rowtype; report_period text := coalesce(nullif(trim(p_period), ''), 'morning');
begin
  if company is null or actor is null or p_date is null or role_name not in ('confirmer', 'cashier') or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if p_received is null or p_received::text in ('NaN', 'Infinity', '-Infinity') or p_received < 0 or p_received <> round(p_received, 2) or p_received >= 1000000000000000000
    or p_remaining is null or p_remaining::text in ('NaN', 'Infinity', '-Infinity') or p_remaining < 0 or p_remaining <> round(p_remaining, 2) or p_remaining >= 1000000000000000000
  then
    raise exception 'Enter valid amounts';
  end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company and (active or role_name = 'cashier') and lower(trim(name)) in ('naira', 'voda', 'mtn')) then
    raise exception 'Choose Naira, Voda or MTN';
  end if;
  if role_name = 'confirmer' then
    if p_shift is not null then raise exception 'Invalid report'; end if;
    if report_period not in ('morning', 'night') then raise exception 'Choose Morning or Night shift'; end if;
  else
    select * into s from public.device_shifts where id = p_shift and company_id = company and cashier_id = actor and business_date = p_date for update;
    if not found or s.status <> 'open' or not exists(select 1 from public.device_shift_balances b where b.shift_id = s.id and b.balance_type_id = p_type) then
      raise exception 'This shift is not open';
    end if;
    report_period := s.period;
    perform public.record_cashier_wallet(p_shift, p_type, p_remaining);
  end if;
  insert into public.staff_daily_money_reports(company_id, actor_id, shift_id, period, business_date, balance_type_id, received, remaining)
    values(company, actor, p_shift, report_period, p_date, p_type, p_received, p_remaining) returning id into result;
  perform public.device_audit(company, result, actor, 'staff.money_reported',
    jsonb_build_object('business_date', p_date, 'shift_id', p_shift, 'period', report_period, 'balance_type_id', p_type, 'received', p_received::text, 'remaining', p_remaining::text));
  return result;
end $$;
revoke all on function public.record_staff_daily_money(date, uuid, uuid, numeric, numeric, text) from public, anon;
grant execute on function public.record_staff_daily_money(date, uuid, uuid, numeric, numeric, text) to authenticated;

drop function if exists public.staff_daily_money_summary(date, uuid);
create or replace function public.staff_daily_money_summary(p_date date, p_shift uuid default null)
returns table(actor_id uuid, shift_id uuid, period text, balance_type_id uuid, received text, remaining text, reported_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); role_name text := public.app_role();
begin
  if company is null or p_date is null or role_name not in ('company_admin', 'confirmer', 'cashier') then raise exception 'Not allowed'; end if;
  return query select distinct on (r.actor_id, r.shift_id, r.period, r.balance_type_id)
    r.actor_id, r.shift_id, r.period, r.balance_type_id, r.received::text, r.remaining::text, r.created_at
    from public.staff_daily_money_reports r
    where r.company_id = company and r.business_date = p_date
      and (p_shift is null or r.shift_id = p_shift)
      and (role_name = 'company_admin' or r.actor_id = auth.uid())
    order by r.actor_id, r.shift_id, r.period, r.balance_type_id, r.created_at desc, r.id desc;
end $$;
revoke all on function public.staff_daily_money_summary(date, uuid) from public, anon;
grant execute on function public.staff_daily_money_summary(date, uuid) to authenticated;

-- 3. Group confirmer-to-cashier totals by shift (and device) so Morning and Night never merge.
drop function if exists public.cashier_transfer_totals(date);
create or replace function public.cashier_transfer_totals(p_date date)
returns table(confirmer_id uuid, cashier_id uuid, period text, device_id uuid, balance_type_id uuid, amount text)
language plpgsql stable security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); role_name text := public.app_role();
begin
  if company is null or p_date is null or role_name not in ('company_admin', 'confirmer') then raise exception 'Not allowed'; end if;
  return query
  select
    a.created_by,
    a.cashier_id,
    coalesce(s.period, 'morning') as period,
    s.device_id,
    a.balance_type_id,
    sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'allocation' and c.target_id = a.id order by c.created_at desc, c.id desc limit 1), a.amount))::text
  from public.allocations a
  left join public.device_shifts s on s.id = a.device_shift_id
  where a.company_id = company and a.business_date = p_date
    and (role_name = 'company_admin' or a.created_by = auth.uid())
  group by a.created_by, a.cashier_id, coalesce(s.period, 'morning'), s.device_id, a.balance_type_id;
end $$;
revoke all on function public.cashier_transfer_totals(date) from public, anon;
grant execute on function public.cashier_transfer_totals(date) to authenticated;

-- 4. Per-shift admin summary for boss notes & confirmer-to-cashier reports.
create or replace function public.admin_confirmer_shift_summary(p_date date)
returns table(confirmer_id uuid, period text, balance_type_id uuid, boss_sent text, sent_to_cashiers text)
language plpgsql stable security definer set search_path = '' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role() <> 'company_admin' or company is null or p_date is null then raise exception 'Not allowed'; end if;
  return query
  with periods(period) as (values ('morning'::text), ('night'::text)),
  boss_notes as (
    select r.created_by as owner_id, coalesce(f.period, 'morning') as period, r.balance_type_id,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'receipt' and c.target_id = r.id order by c.created_at desc, c.id desc limit 1), r.amount) as amount
    from public.receipts r
    left join public.fundings f on f.id = r.funding_id
    where r.company_id = company and r.business_date = p_date
    union all
    select f.confirmer_id, f.period, f.balance_type_id,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'funding' and c.target_id = f.id order by c.created_at desc, c.id desc limit 1), f.amount)
    from public.fundings f
    where f.company_id = company and f.business_date = p_date
      and not exists(select 1 from public.receipts r where r.funding_id = f.id)
      and (select tr.status from public.transfer_responses tr where tr.funding_id = f.id order by tr.created_at desc, tr.id desc limit 1) in ('confirmed', 'recorded')
  ),
  cashier_reports as (
    select a.created_by as owner_id, coalesce(s.period, 'morning') as period, a.balance_type_id,
      coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'allocation' and c.target_id = a.id order by c.created_at desc, c.id desc limit 1), a.amount) as amount
    from public.allocations a
    left join public.device_shifts s on s.id = a.device_shift_id
    where a.company_id = company and a.business_date = p_date
  )
  select
    p.id,
    per.period,
    t.id,
    coalesce((select sum(b.amount) from boss_notes b where b.owner_id = p.id and b.period = per.period and b.balance_type_id = t.id), 0)::text,
    coalesce((select sum(c.amount) from cashier_reports c where c.owner_id = p.id and c.period = per.period and c.balance_type_id = t.id), 0)::text
  from public.profiles p
  cross join periods per
  cross join public.balance_types t
  where p.company_id = company and p.role = 'confirmer' and t.company_id = company;
end $$;
revoke all on function public.admin_confirmer_shift_summary(date) from public, anon;
grant execute on function public.admin_confirmer_shift_summary(date) to authenticated;

-- 5. Include shift period in operational activity logs for boss notes and confirmer-to-cashier reports.
create or replace function public.record_operational_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  event_company uuid;
  event_subject uuid;
  affected uuid;
  editor_name text;
  affected_name text;
  action_name text;
  event_details jsonb := '{}'::jsonb;
  related_date date;
  related_period text;
begin
  if auth.uid() is null then return new; end if;
  select full_name into editor_name from public.profiles where id = auth.uid();
  if editor_name is null then return new; end if;
  if tg_table_name = 'companies' then
    event_company := new.id;
  else
    event_company := new.company_id;
  end if;
  event_subject := new.id;

  if tg_table_name = 'fundings' then
    action_name := 'funding.created'; affected := new.confirmer_id;
    event_details := jsonb_build_object('amount', new.amount::text, 'balance_type_id', new.balance_type_id, 'business_date', new.business_date, 'period', new.period);
  elsif tg_table_name = 'receipts' then
    action_name := 'receipt.created'; affected := new.created_by;
    event_details := jsonb_build_object('amount', new.amount::text, 'balance_type_id', new.balance_type_id, 'business_date', new.business_date, 'funding_id', new.funding_id);
  elsif tg_table_name = 'allocations' then
    action_name := 'allocation.created'; affected := new.cashier_id;
    select period into related_period from public.device_shifts where id = new.device_shift_id;
    event_details := jsonb_build_object('amount', new.amount::text, 'balance_type_id', new.balance_type_id, 'business_date', new.business_date, 'period', coalesce(related_period, 'morning'));
  elsif tg_table_name = 'acknowledgements' then
    action_name := 'allocation.acknowledged'; affected := new.cashier_id;
    select business_date into related_date from public.allocations where id = new.allocation_id;
    event_details := jsonb_build_object('status', new.status, 'note', new.note, 'allocation_id', new.allocation_id, 'business_date', related_date);
  elsif tg_table_name = 'daily_reports' then
    action_name := 'report.submitted'; affected := new.cashier_id;
    event_details := jsonb_build_object('business_date', new.business_date, 'period', new.period, 'notes', new.notes);
  elsif tg_table_name = 'report_lines' then
    action_name := 'report.line.recorded';
    select cashier_id, business_date, period into affected, related_date, related_period
      from public.daily_reports where id = new.report_id;
    event_details := jsonb_build_object('amount', new.amount::text, 'balance_type_id', new.balance_type_id, 'business_date', related_date, 'period', related_period, 'report_id', new.report_id);
  elsif tg_table_name = 'corrections' then
    action_name := 'record.corrected';
    if new.target_kind = 'report_line' then
      select r.cashier_id, r.business_date, r.period into affected, related_date, related_period
        from public.report_lines l join public.daily_reports r on r.id = l.report_id
        where l.id = new.target_id;
    elsif new.target_kind = 'allocation' then
      select a.cashier_id, a.business_date, s.period into affected, related_date, related_period
        from public.allocations a left join public.device_shifts s on s.id = a.device_shift_id where a.id = new.target_id;
    elsif new.target_kind = 'funding' then
      select confirmer_id, business_date, period into affected, related_date, related_period
        from public.fundings where id = new.target_id;
    elsif new.target_kind = 'receipt' then
      select created_by, business_date into affected, related_date
        from public.receipts where id = new.target_id;
    end if;
    event_details := jsonb_build_object('target_kind', new.target_kind, 'target_id', new.target_id,
      'before', new.original_amount::text, 'after', new.corrected_amount::text,
      'reason', new.reason, 'business_date', related_date, 'period', related_period);
  elsif tg_table_name = 'balance_types' then
    if tg_op = 'UPDATE' then
      if old.name = new.name and old.active = new.active then return new; end if;
    end if;
    action_name := case when tg_op = 'INSERT' then 'balance_type.created' else 'balance_type.updated' end;
    event_details := jsonb_build_object('name', new.name, 'active', new.active);
  elsif tg_table_name = 'companies' then
    if tg_op = 'UPDATE' and old.timezone = new.timezone and old.subscription_status = new.subscription_status
       and old.subscription_starts_on is not distinct from new.subscription_starts_on
       and old.subscription_ends_on is not distinct from new.subscription_ends_on then return new; end if;
    action_name := 'company.updated';
    event_details := jsonb_build_object('timezone', new.timezone, 'subscription_status', new.subscription_status,
      'subscription_starts_on', new.subscription_starts_on, 'subscription_ends_on', new.subscription_ends_on);
  else
    return new;
  end if;

  if affected is not null then
    select full_name into affected_name from public.profiles where id = affected;
  end if;
  event_details := event_details || jsonb_strip_nulls(jsonb_build_object(
    'actor_name', editor_name, 'affected_name', affected_name));
  insert into public.audit_events(company_id, actor_id, affected_actor_id, action, subject_id, details)
    values(event_company, auth.uid(), affected, action_name, event_subject, event_details);
  return new;
end $$;

notify pgrst, 'reload schema';
commit;
