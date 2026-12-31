-- Allow company_admin to strike through (and restore) any row on Confirmer or Cashier report tables
-- without deleting underlying financial records.
begin;

create table if not exists public.struck_report_rows (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  business_date date not null,
  period text not null check (period in ('morning', 'night')),
  stage text not null check (stage in ('confirmer', 'cashier')),
  person_id uuid references public.profiles(id),
  shift_id uuid references public.device_shifts(id),
  balance_type_id uuid not null references public.balance_types(id),
  struck_by uuid not null references public.profiles(id),
  struck_at timestamptz not null default now(),
  constraint struck_report_rows_person_or_shift
    check (person_id is not null or (stage = 'cashier' and shift_id is not null))
);

create unique index if not exists struck_report_rows_unique
  on public.struck_report_rows (
    company_id,
    business_date,
    period,
    stage,
    coalesce(person_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(shift_id, '00000000-0000-0000-0000-000000000000'::uuid),
    balance_type_id
  );

alter table public.struck_report_rows enable row level security;

drop policy if exists struck_rows_admin_read on public.struck_report_rows;
create policy struck_rows_admin_read
  on public.struck_report_rows
  for select to authenticated
  using (company_id = public.app_company_id() and public.app_role() = 'company_admin');

drop policy if exists account_must_be_enabled on public.struck_report_rows;
create policy account_must_be_enabled
  on public.struck_report_rows
  as restrictive for all to authenticated
  using ((select public.app_account_enabled()))
  with check ((select public.app_account_enabled()));

grant select on public.struck_report_rows to authenticated, service_role;

create or replace function public.admin_toggle_report_strikethrough(
  p_date date,
  p_period text,
  p_stage text,
  p_person uuid,
  p_shift uuid,
  p_type uuid,
  p_struck boolean
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid();
  existing_id uuid; editor_name text; affected_name text;
begin
  if public.app_role() <> 'company_admin' or company is null or actor is null or p_date is null or p_type is null or p_struck is null or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if p_period not in ('morning', 'night') or p_stage not in ('confirmer', 'cashier') then
    raise exception 'Invalid report selection';
  end if;
  if p_person is null and not (p_stage = 'cashier' and p_shift is not null) then
    raise exception 'Not allowed';
  end if;

  select id into existing_id
  from public.struck_report_rows
  where company_id = company
    and business_date = p_date
    and period = p_period
    and stage = p_stage
    and (
      (p_stage = 'cashier' and p_shift is not null and shift_id = p_shift)
      or (person_id is not distinct from p_person and shift_id is not distinct from p_shift)
    )
    and balance_type_id = p_type
  limit 1;

  if p_struck then
    if existing_id is null then
      insert into public.struck_report_rows(company_id, business_date, period, stage, person_id, shift_id, balance_type_id, struck_by)
        values(company, p_date, p_period, p_stage, p_person, p_shift, p_type, actor)
        returning id into existing_id;
    else
      update public.struck_report_rows set struck_by = actor, struck_at = now() where id = existing_id;
    end if;
  else
    delete from public.struck_report_rows
    where company_id = company
      and business_date = p_date
      and period = p_period
      and stage = p_stage
      and (
        (p_stage = 'cashier' and p_shift is not null and shift_id = p_shift)
        or (person_id is not distinct from p_person and shift_id is not distinct from p_shift)
      )
      and balance_type_id = p_type;
  end if;

  select full_name into editor_name from public.profiles where id = actor;
  if p_person is not null then
    select full_name into affected_name from public.profiles where id = p_person;
  end if;
  insert into public.audit_events(company_id, actor_id, affected_actor_id, action, subject_id, details)
    values(company, actor, p_person, case when p_struck then 'admin.row_struck_through' else 'admin.row_restored' end, existing_id,
      jsonb_strip_nulls(jsonb_build_object(
        'actor_name', editor_name,
        'affected_name', affected_name,
        'business_date', p_date,
        'period', p_period,
        'stage', p_stage,
        'shift_id', p_shift,
        'balance_type_id', p_type
      )));
  return p_struck;
end $$;
revoke all on function public.admin_toggle_report_strikethrough(date, text, text, uuid, uuid, uuid, boolean) from public, anon;
grant execute on function public.admin_toggle_report_strikethrough(date, text, text, uuid, uuid, uuid, boolean) to authenticated;

notify pgrst, 'reload schema';
commit;
