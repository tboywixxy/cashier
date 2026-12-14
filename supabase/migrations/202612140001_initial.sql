-- All financial rows carry company_id. Application identities use auth.uid(); no
-- platform role is granted read access to operational tables.
create extension if not exists pgcrypto;

create table public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 120),
  contact_email text not null,
  timezone text not null default 'Africa/Lagos',
  subscription_status text not null default 'trial' check (subscription_status in ('trial','active','suspended','expired')),
  subscription_starts_on date,
  subscription_ends_on date,
  internal_notes text not null default '',
  created_at timestamptz not null default now(),
  check (subscription_ends_on is null or subscription_starts_on is null or subscription_ends_on >= subscription_starts_on)
);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  company_id uuid references public.companies(id),
  full_name text not null check (length(trim(full_name)) between 2 and 120),
  email text not null,
  role text not null check (role in ('platform_admin','company_admin','confirmer','cashier')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  check ((role = 'platform_admin' and company_id is null) or (role <> 'platform_admin' and company_id is not null))
);
create index profiles_company_role_idx on public.profiles(company_id, role);

create function public.app_role() returns text language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = (select auth.uid()) and active = true
$$;
create function public.app_company_id() returns uuid language sql stable security definer set search_path = '' as $$
  select company_id from public.profiles where id = (select auth.uid()) and active = true
$$;
create function public.app_entitled(p_company_id uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.companies where id = p_company_id
    and subscription_status in ('trial','active')
    and (subscription_starts_on is null or subscription_starts_on <= (now() at time zone timezone)::date)
    and (subscription_ends_on is null or subscription_ends_on >= (now() at time zone timezone)::date))
$$;
revoke all on function public.app_role(), public.app_company_id(), public.app_entitled(uuid) from public;
grant execute on function public.app_role(), public.app_company_id(), public.app_entitled(uuid) to authenticated;

create table public.subscription_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  actor_id uuid not null references public.profiles(id),
  old_status text not null,
  new_status text not null,
  old_ends_on date,
  new_ends_on date,
  note text not null default '',
  occurred_at timestamptz not null default now()
);
create index subscription_events_company_idx on public.subscription_events(company_id, occurred_at desc);

create table public.balance_types (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  name text not null check (length(trim(name)) between 1 and 60),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique(company_id, name),
  unique(company_id, id)
);

create table public.fundings (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  confirmer_id uuid not null references public.profiles(id),
  balance_type_id uuid not null,
  business_date date not null,
  amount numeric(20,2) not null check (amount > 0),
  reference text not null default '',
  notes text not null default '',
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  foreign key(company_id, balance_type_id) references public.balance_types(company_id, id)
);
create index fundings_company_date_idx on public.fundings(company_id, business_date desc);

create table public.receipts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  funding_id uuid not null references public.fundings(id),
  balance_type_id uuid not null,
  business_date date not null,
  amount numeric(20,2) not null check (amount > 0),
  reference text not null default '',
  notes text not null default '',
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  unique(funding_id),
  foreign key(company_id, balance_type_id) references public.balance_types(company_id, id)
);
create index receipts_company_date_idx on public.receipts(company_id, business_date desc);

create table public.allocations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  cashier_id uuid not null references public.profiles(id),
  balance_type_id uuid not null,
  business_date date not null,
  amount numeric(20,2) not null check (amount > 0),
  reference text not null default '',
  notes text not null default '',
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  foreign key(company_id, balance_type_id) references public.balance_types(company_id, id)
);
create index allocations_company_date_idx on public.allocations(company_id, business_date desc);
create index allocations_cashier_date_idx on public.allocations(cashier_id, business_date desc);

create table public.acknowledgements (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  allocation_id uuid not null unique references public.allocations(id),
  cashier_id uuid not null references public.profiles(id),
  status text not null check(status in ('received','difference')),
  note text not null default '',
  created_at timestamptz not null default now(),
  check(status <> 'difference' or length(trim(note)) > 0)
);

create table public.daily_reports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  cashier_id uuid not null references public.profiles(id),
  business_date date not null,
  period text not null check(period in ('morning','night')),
  notes text not null default '',
  submitted_at timestamptz not null default now(),
  unique(company_id, cashier_id, business_date, period)
);
create index daily_reports_company_date_idx on public.daily_reports(company_id, business_date desc);

create table public.report_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  report_id uuid not null references public.daily_reports(id),
  balance_type_id uuid not null,
  amount numeric(20,2) not null check(amount >= 0),
  unique(report_id, balance_type_id),
  foreign key(company_id, balance_type_id) references public.balance_types(company_id, id)
);

create table public.corrections (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  target_kind text not null check(target_kind in ('funding','receipt','allocation','report_line')),
  target_id uuid not null,
  original_amount numeric(20,2) not null,
  corrected_amount numeric(20,2) not null check(corrected_amount >= 0),
  reason text not null check(length(trim(reason)) >= 5),
  author_id uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  check(original_amount <> corrected_amount)
);
create index corrections_target_idx on public.corrections(target_kind, target_id, created_at desc);
create index corrections_company_idx on public.corrections(company_id, created_at desc);

create table public.audit_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies(id),
  actor_id uuid not null references public.profiles(id),
  action text not null,
  subject_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Cross-table constraints cannot be expressed by foreign keys alone.
create function public.validate_operational_row() returns trigger language plpgsql security definer set search_path = '' as $$
declare p record; f record; a record; r record;
begin
  if tg_table_name = 'fundings' then
    if not exists(select 1 from public.balance_types where id=new.balance_type_id and company_id=new.company_id and active) then raise exception 'Inactive balance type'; end if;
    select company_id, role, active into p from public.profiles where id = new.confirmer_id;
    if p.company_id is distinct from new.company_id or p.role <> 'confirmer' or not p.active then raise exception 'Invalid confirmer'; end if;
  elsif tg_table_name = 'receipts' then
    select company_id, confirmer_id, balance_type_id into f from public.fundings where id = new.funding_id;
    if f.company_id is distinct from new.company_id or f.confirmer_id is distinct from new.created_by or f.balance_type_id is distinct from new.balance_type_id then raise exception 'Receipt must match assigned funding and balance type'; end if;
  elsif tg_table_name = 'allocations' then
    if not exists(select 1 from public.balance_types where id=new.balance_type_id and company_id=new.company_id and active) then raise exception 'Inactive balance type'; end if;
    select company_id, role, active into p from public.profiles where id = new.cashier_id;
    if p.company_id is distinct from new.company_id or p.role <> 'cashier' or not p.active then raise exception 'Invalid cashier'; end if;
  elsif tg_table_name = 'acknowledgements' then
    select company_id, cashier_id into a from public.allocations where id = new.allocation_id;
    if a.company_id is distinct from new.company_id or a.cashier_id is distinct from new.cashier_id then raise exception 'Allocation does not belong to cashier'; end if;
  elsif tg_table_name = 'daily_reports' then
    select company_id, role, active into p from public.profiles where id = new.cashier_id;
    if p.company_id is distinct from new.company_id or p.role <> 'cashier' or not p.active then raise exception 'Invalid report cashier'; end if;
  elsif tg_table_name = 'report_lines' then
    select company_id into r from public.daily_reports where id = new.report_id;
    if r.company_id is distinct from new.company_id then raise exception 'Report line company mismatch'; end if;
  end if;
  if tg_table_name in ('fundings','receipts','allocations','acknowledgements') then new.created_at := now(); end if;
  if tg_table_name = 'daily_reports' then new.submitted_at := now(); end if;
  return new;
end $$;
create trigger validate_funding before insert on public.fundings for each row execute function public.validate_operational_row();
create trigger validate_receipt before insert on public.receipts for each row execute function public.validate_operational_row();
create trigger validate_allocation before insert on public.allocations for each row execute function public.validate_operational_row();
create trigger validate_ack before insert on public.acknowledgements for each row execute function public.validate_operational_row();
create trigger validate_report before insert on public.daily_reports for each row execute function public.validate_operational_row();
create trigger validate_line before insert on public.report_lines for each row execute function public.validate_operational_row();

create function public.reject_financial_mutation() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'Submitted financial entries are immutable; add a correction'; end $$;
create trigger no_funding_change before update or delete on public.fundings for each row execute function public.reject_financial_mutation();
create trigger no_receipt_change before update or delete on public.receipts for each row execute function public.reject_financial_mutation();
create trigger no_allocation_change before update or delete on public.allocations for each row execute function public.reject_financial_mutation();
create trigger no_ack_change before update or delete on public.acknowledgements for each row execute function public.reject_financial_mutation();
create trigger no_report_change before update or delete on public.daily_reports for each row execute function public.reject_financial_mutation();
create trigger no_line_change before update or delete on public.report_lines for each row execute function public.reject_financial_mutation();
create trigger no_correction_change before update or delete on public.corrections for each row execute function public.reject_financial_mutation();

create function public.validate_correction() returns trigger language plpgsql security definer set search_path = '' as $$
declare target_company uuid; owner_id uuid; base_amount numeric(20,2); last_amount numeric(20,2); actor_role text;
begin
  actor_role := public.app_role();
  if new.target_kind = 'funding' then
    select company_id, created_by, amount into target_company, owner_id, base_amount from public.fundings where id = new.target_id;
  elsif new.target_kind = 'receipt' then
    select company_id, created_by, amount into target_company, owner_id, base_amount from public.receipts where id = new.target_id;
  elsif new.target_kind = 'allocation' then
    select company_id, created_by, amount into target_company, owner_id, base_amount from public.allocations where id = new.target_id;
  else
    select l.company_id, r.cashier_id, l.amount into target_company, owner_id, base_amount
      from public.report_lines l join public.daily_reports r on r.id = l.report_id where l.id = new.target_id;
  end if;
  if target_company is null or target_company is distinct from new.company_id or new.author_id is distinct from auth.uid() then raise exception 'Invalid correction target'; end if;
  if actor_role <> 'company_admin' and not (owner_id = auth.uid() and actor_role in ('confirmer','cashier')) then raise exception 'Not allowed to correct this entry'; end if;
  select corrected_amount into last_amount from public.corrections where target_kind = new.target_kind and target_id = new.target_id order by created_at desc, id desc limit 1;
  new.original_amount := coalesce(last_amount, base_amount);
  if new.original_amount = new.corrected_amount then raise exception 'Correction must change the amount'; end if;
  new.created_at := now();
  return new;
end $$;
create trigger validate_correction_insert before insert on public.corrections for each row execute function public.validate_correction();

create function public.can_view_correction(p_kind text, p_id uuid) returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  if public.app_role() = 'company_admin' then return true; end if;
  if p_kind = 'funding' then return exists(select 1 from public.fundings where id=p_id and confirmer_id=auth.uid()); end if;
  if p_kind = 'receipt' then return exists(select 1 from public.receipts where id=p_id and created_by=auth.uid()); end if;
  if p_kind = 'allocation' then return exists(select 1 from public.allocations where id=p_id and (cashier_id=auth.uid() or created_by=auth.uid())); end if;
  if p_kind = 'report_line' then return exists(select 1 from public.report_lines l join public.daily_reports r on r.id=l.report_id where l.id=p_id and r.cashier_id=auth.uid()); end if;
  return false;
end $$;
revoke all on function public.can_view_correction(text,uuid) from public;
grant execute on function public.can_view_correction(text,uuid) to authenticated;

alter table public.companies enable row level security;
alter table public.profiles enable row level security;
alter table public.subscription_events enable row level security;
alter table public.balance_types enable row level security;
alter table public.fundings enable row level security;
alter table public.receipts enable row level security;
alter table public.allocations enable row level security;
alter table public.acknowledgements enable row level security;
alter table public.daily_reports enable row level security;
alter table public.report_lines enable row level security;
alter table public.corrections enable row level security;
alter table public.audit_events enable row level security;

create policy companies_read on public.companies for select to authenticated using (id=public.app_company_id() or public.app_role()='platform_admin');
create policy profiles_read on public.profiles for select to authenticated using (id=auth.uid() or (company_id=public.app_company_id() and public.app_role() in ('company_admin','confirmer')) or public.app_role()='platform_admin');
create policy subscriptions_read on public.subscription_events for select to authenticated using (public.app_role()='platform_admin' or (company_id=public.app_company_id() and public.app_role()='company_admin'));
create policy types_read on public.balance_types for select to authenticated using (company_id=public.app_company_id());
create policy types_insert on public.balance_types for insert to authenticated with check(company_id=public.app_company_id() and public.app_role()='company_admin');
create policy types_update on public.balance_types for update to authenticated using(company_id=public.app_company_id() and public.app_role()='company_admin') with check(company_id=public.app_company_id() and public.app_role()='company_admin');
create policy funding_read on public.fundings for select to authenticated using(company_id=public.app_company_id() and (public.app_role()='company_admin' or confirmer_id=auth.uid()));
create policy funding_insert on public.fundings for insert to authenticated with check(company_id=public.app_company_id() and public.app_role()='company_admin' and created_by=auth.uid() and public.app_entitled(company_id));
create policy receipt_read on public.receipts for select to authenticated using(company_id=public.app_company_id() and (public.app_role()='company_admin' or created_by=auth.uid()));
create policy receipt_insert on public.receipts for insert to authenticated with check(company_id=public.app_company_id() and public.app_role()='confirmer' and created_by=auth.uid() and public.app_entitled(company_id));
create policy allocation_read on public.allocations for select to authenticated using(company_id=public.app_company_id() and (public.app_role()='company_admin' or created_by=auth.uid() or cashier_id=auth.uid()));
create policy allocation_insert on public.allocations for insert to authenticated with check(company_id=public.app_company_id() and public.app_role()='confirmer' and created_by=auth.uid() and public.app_entitled(company_id));
create policy ack_read on public.acknowledgements for select to authenticated using(company_id=public.app_company_id() and (public.app_role()='company_admin' or cashier_id=auth.uid() or exists(select 1 from public.allocations a where a.id=allocation_id and a.created_by=auth.uid())));
create policy ack_insert on public.acknowledgements for insert to authenticated with check(company_id=public.app_company_id() and public.app_role()='cashier' and cashier_id=auth.uid() and public.app_entitled(company_id));
create policy reports_read on public.daily_reports for select to authenticated using(company_id=public.app_company_id() and (public.app_role()='company_admin' or cashier_id=auth.uid()));
create policy lines_read on public.report_lines for select to authenticated using(company_id=public.app_company_id() and exists(select 1 from public.daily_reports r where r.id=report_id));
create policy corrections_read on public.corrections for select to authenticated using(company_id=public.app_company_id() and public.can_view_correction(target_kind,target_id));
create policy corrections_insert on public.corrections for insert to authenticated with check(company_id=public.app_company_id() and author_id=auth.uid() and public.app_entitled(company_id) and public.app_role() in ('company_admin','confirmer','cashier'));
create policy audit_read on public.audit_events for select to authenticated using((company_id=public.app_company_id() and public.app_role()='company_admin') or (company_id is null and public.app_role()='platform_admin'));

-- No client-side inserts into identities, subscriptions, or audit events. Staff
-- invitations and company creation are narrow, role-checked server operations.
grant select on public.companies, public.profiles, public.subscription_events, public.balance_types, public.fundings, public.receipts, public.allocations, public.acknowledgements, public.daily_reports, public.report_lines, public.corrections, public.audit_events to authenticated;
grant insert on public.balance_types, public.fundings, public.receipts, public.allocations, public.acknowledgements, public.corrections to authenticated;
grant update(name,active) on public.balance_types to authenticated;
revoke insert, update, delete on public.daily_reports, public.report_lines from authenticated, anon, public;

create function public.set_subscription(p_company_id uuid, p_status text, p_starts_on date, p_ends_on date, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare old_row public.companies%rowtype;
begin
  if public.app_role() <> 'platform_admin' then raise exception 'Forbidden'; end if;
  if p_status not in ('trial','active','suspended','expired') or (p_starts_on is not null and p_ends_on is not null and p_ends_on < p_starts_on) then raise exception 'Invalid subscription'; end if;
  select * into old_row from public.companies where id=p_company_id for update;
  if not found then raise exception 'Company not found'; end if;
  update public.companies set subscription_status=p_status, subscription_starts_on=p_starts_on, subscription_ends_on=p_ends_on where id=p_company_id;
  insert into public.subscription_events(company_id,actor_id,old_status,new_status,old_ends_on,new_ends_on,note)
    values(p_company_id,auth.uid(),old_row.subscription_status,p_status,old_row.subscription_ends_on,p_ends_on,coalesce(p_note,''));
end $$;
revoke all on function public.set_subscription(uuid,text,date,date,text) from public;
grant execute on function public.set_subscription(uuid,text,date,date,text) to authenticated;

create function public.set_company_timezone(p_timezone text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.app_role() <> 'company_admin' or not exists(select 1 from pg_catalog.pg_timezone_names where name=p_timezone) then raise exception 'Invalid timezone or role'; end if;
  update public.companies set timezone=p_timezone where id=public.app_company_id();
end $$;
revoke all on function public.set_company_timezone(text) from public;
grant execute on function public.set_company_timezone(text) to authenticated;

create function public.submit_daily_report(p_date date, p_period text, p_notes text, p_lines jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare company uuid; report uuid; item jsonb; type_id uuid; amount_value numeric(20,2);
begin
  company := public.app_company_id();
  if public.app_role() <> 'cashier' or not public.app_entitled(company) or p_period not in ('morning','night') or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines)=0 or jsonb_array_length(p_lines)>50 then raise exception 'Invalid report or subscription'; end if;
  insert into public.daily_reports(company_id,cashier_id,business_date,period,notes) values(company,auth.uid(),p_date,p_period,coalesce(p_notes,'')) returning id into report;
  for item in select value from jsonb_array_elements(p_lines) loop
    type_id := (item->>'balance_type_id')::uuid;
    if (item->>'amount') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$' then raise exception 'Invalid amount precision'; end if;
    amount_value := (item->>'amount')::numeric(20,2);
    if amount_value < 0 or not exists(select 1 from public.balance_types where id=type_id and company_id=company and active) then raise exception 'Invalid report line'; end if;
    insert into public.report_lines(company_id,report_id,balance_type_id,amount) values(company,report,type_id,amount_value);
  end loop;
  return report;
end $$;
revoke all on function public.submit_daily_report(date,text,text,jsonb) from public;
grant execute on function public.submit_daily_report(date,text,text,jsonb) to authenticated;

create function public.touch_profile() returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set last_seen_at=now() where id=auth.uid() and active=true;
end $$;
revoke all on function public.touch_profile() from public;
grant execute on function public.touch_profile() to authenticated;

-- PostgreSQL numeric JSON values become JavaScript numbers in PostgREST clients.
-- These invoker views keep amount values as decimal text while inheriting the
-- base tables' RLS policies. Writes still target the constrained base tables.
create view public.fundings_app with (security_invoker = true) as
  select id,company_id,confirmer_id,balance_type_id,business_date,amount::text as amount,reference,notes,created_by,created_at from public.fundings;
create view public.receipts_app with (security_invoker = true) as
  select id,company_id,funding_id,balance_type_id,business_date,amount::text as amount,reference,notes,created_by,created_at from public.receipts;
create view public.allocations_app with (security_invoker = true) as
  select id,company_id,cashier_id,balance_type_id,business_date,amount::text as amount,reference,notes,created_by,created_at from public.allocations;
create view public.report_lines_app with (security_invoker = true) as
  select id,company_id,report_id,balance_type_id,amount::text as amount from public.report_lines;
create view public.corrections_app with (security_invoker = true) as
  select id,company_id,target_kind,target_id,original_amount::text as original_amount,corrected_amount::text as corrected_amount,reason,author_id,created_at from public.corrections;
grant select on public.fundings_app,public.receipts_app,public.allocations_app,public.report_lines_app,public.corrections_app to authenticated;
