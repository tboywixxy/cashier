-- Add customer_care role and boss_remittance_reports table for:
-- 1. Confirmer Telecel remittances sent to the boss at 12pm, 5pm, and 5am
-- 2. Customer Care MTN remittances sent to the boss at 12pm, 5pm, and 5am (2 staff per shift)
-- Strictly additive: leaves all existing confirmer, cashier, and admin tables untouched.
begin;

alter table public.profiles
  drop constraint if exists profiles_role_check;

alter table public.profiles
  add constraint profiles_role_check
  check (role in ('platform_admin', 'company_admin', 'confirmer', 'cashier', 'customer_care'));

create table if not exists public.boss_remittance_reports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  actor_id uuid not null references public.profiles(id),
  reporter_role text not null check (reporter_role in ('confirmer', 'customer_care')),
  channel text not null check (channel in ('telecel', 'mtn')),
  business_date date not null,
  period text not null check (period in ('morning', 'night')),
  report_slot text not null check (report_slot in ('12pm', '5pm', '5am')),
  slot_seat smallint not null default 1 check (slot_seat in (1, 2)),
  staff_name text not null check (length(trim(staff_name)) between 2 and 120),
  amount numeric(20,2) not null check (amount >= 0),
  notes text not null default '' check (length(notes) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint boss_remittance_role_channel_seat check (
    (reporter_role = 'confirmer' and channel = 'telecel' and slot_seat = 1)
    or (reporter_role = 'customer_care' and channel = 'mtn' and slot_seat in (1, 2))
  ),
  constraint boss_remittance_period_slot check (
    (period = 'morning' and report_slot in ('12pm', '5pm'))
    or (period = 'night' and report_slot = '5am')
  )
);

create unique index if not exists boss_remittance_reports_slot_seat_uidx
  on public.boss_remittance_reports (company_id, business_date, reporter_role, channel, report_slot, slot_seat);

create unique index if not exists boss_remittance_reports_slot_actor_uidx
  on public.boss_remittance_reports (company_id, business_date, reporter_role, channel, report_slot, actor_id);

create index if not exists boss_remittance_reports_company_date_idx
  on public.boss_remittance_reports (company_id, business_date, reporter_role, report_slot);

create or replace view public.boss_remittance_reports_app with (security_invoker = true) as
  select
    id,
    company_id,
    actor_id,
    reporter_role,
    channel,
    business_date,
    period,
    report_slot,
    slot_seat,
    staff_name,
    amount::text as amount,
    notes,
    created_at,
    updated_at
  from public.boss_remittance_reports;

alter table public.boss_remittance_reports enable row level security;

drop policy if exists boss_remittances_admin_read on public.boss_remittance_reports;
create policy boss_remittances_admin_read
  on public.boss_remittance_reports
  for select to authenticated
  using (company_id = public.app_company_id() and public.app_role() = 'company_admin');

drop policy if exists boss_remittances_confirmer_read on public.boss_remittance_reports;
create policy boss_remittances_confirmer_read
  on public.boss_remittance_reports
  for select to authenticated
  using (
    company_id = public.app_company_id()
    and public.app_role() = 'confirmer'
    and actor_id = (select auth.uid())
  );

drop policy if exists account_must_be_enabled on public.boss_remittance_reports;
create policy account_must_be_enabled
  on public.boss_remittance_reports
  as restrictive for all to authenticated
  using ((select public.app_account_enabled()))
  with check ((select public.app_account_enabled()));

grant select on public.boss_remittance_reports, public.boss_remittance_reports_app to authenticated;
grant select, insert, update on public.boss_remittance_reports to service_role;
grant select on public.boss_remittance_reports_app to service_role;

notify pgrst, 'reload schema';
commit;
