-- Keep an append-only, company-scoped history of operational changes.
alter table public.audit_events
  add column affected_actor_id uuid references public.profiles(id);
create index audit_events_company_time_idx on public.audit_events(company_id, created_at desc);
create index audit_events_affected_time_idx on public.audit_events(affected_actor_id, created_at desc);
update public.audit_events a set details = a.details || jsonb_build_object('actor_name', p.full_name)
  from public.profiles p where p.id = a.actor_id and not (a.details ? 'actor_name');
update public.audit_events a set affected_actor_id = p.id
  from public.profiles p where a.subject_id = p.id and a.action like 'staff.%';

drop policy audit_read on public.audit_events;
create policy audit_read on public.audit_events for select to authenticated using (
  (company_id = public.app_company_id() and
    (public.app_role() = 'company_admin' or actor_id = auth.uid() or affected_actor_id = auth.uid()))
  or (company_id is null and public.app_role() = 'platform_admin')
);

create function public.reject_audit_mutation() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'Activity history cannot be changed';
end $$;
create trigger no_audit_change before update or delete on public.audit_events
  for each row execute function public.reject_audit_mutation();

-- Store the editor's name and role at edit time, even if their profile changes.
alter table public.corrections
  add column author_name text not null default '',
  add column author_role text not null default '';
-- Existing corrections are immutable to app users. Pause only that guard while
-- filling these new metadata columns, then restore it in the same migration.
alter table public.corrections disable trigger no_correction_change;
update public.corrections c
  set author_name = p.full_name, author_role = p.role
  from public.profiles p where p.id = c.author_id;
alter table public.corrections enable trigger no_correction_change;

create function public.stamp_correction_author() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select full_name, role into new.author_name, new.author_role
    from public.profiles where id = auth.uid();
  if new.author_name is null then raise exception 'Correction author not found'; end if;
  return new;
end $$;
-- The existing validate_correction_insert trigger runs first by name.
create trigger z_stamp_correction_author before insert on public.corrections
  for each row execute function public.stamp_correction_author();

create or replace view public.corrections_app with (security_invoker = true) as
  select id,company_id,target_kind,target_id,original_amount::text as original_amount,
    corrected_amount::text as corrected_amount,reason,author_id,created_at,
    author_name,author_role
  from public.corrections;

create function public.record_operational_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  action_name text;
  affected uuid;
  event_company uuid;
  event_subject uuid;
  event_details jsonb := '{}'::jsonb;
  editor_name text;
  affected_name text;
  related_date date;
  related_period text;
begin
  -- Service-role identity changes have their own explicit audit entries.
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
    event_details := jsonb_build_object('amount', new.amount::text, 'balance_type_id', new.balance_type_id, 'business_date', new.business_date);
  elsif tg_table_name = 'receipts' then
    action_name := 'receipt.created'; affected := new.created_by;
    event_details := jsonb_build_object('amount', new.amount::text, 'balance_type_id', new.balance_type_id, 'business_date', new.business_date, 'funding_id', new.funding_id);
  elsif tg_table_name = 'allocations' then
    action_name := 'allocation.created'; affected := new.cashier_id;
    event_details := jsonb_build_object('amount', new.amount::text, 'balance_type_id', new.balance_type_id, 'business_date', new.business_date);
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
      select cashier_id, business_date into affected, related_date
        from public.allocations where id = new.target_id;
    elsif new.target_kind = 'funding' then
      select confirmer_id, business_date into affected, related_date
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
  insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
    values(event_company,auth.uid(),affected,action_name,event_subject,event_details);
  return new;
end $$;

create trigger audit_funding after insert on public.fundings for each row execute function public.record_operational_activity();
create trigger audit_receipt after insert on public.receipts for each row execute function public.record_operational_activity();
create trigger audit_allocation after insert on public.allocations for each row execute function public.record_operational_activity();
create trigger audit_ack after insert on public.acknowledgements for each row execute function public.record_operational_activity();
create trigger audit_report after insert on public.daily_reports for each row execute function public.record_operational_activity();
create trigger audit_line after insert on public.report_lines for each row execute function public.record_operational_activity();
create trigger audit_correction after insert on public.corrections for each row execute function public.record_operational_activity();
create trigger audit_type after insert or update on public.balance_types for each row execute function public.record_operational_activity();
create trigger audit_company after update on public.companies for each row execute function public.record_operational_activity();

revoke all on function public.reject_audit_mutation(), public.stamp_correction_author(), public.record_operational_activity() from public;
