-- Allow company_admin to accept a known closing-balance difference (e.g. bank/transfer charges)
-- so it displays in a lighter green accepted state instead of red.
begin;

create table if not exists public.accepted_report_differences (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  business_date date not null,
  period text not null check (period in ('morning', 'night')),
  stage text not null check (stage in ('confirmer', 'cashier')),
  person_id uuid not null references public.profiles(id),
  shift_id uuid references public.device_shifts(id),
  balance_type_id uuid not null references public.balance_types(id),
  accepted_by uuid not null references public.profiles(id),
  accepted_at timestamptz not null default now()
);

create unique index if not exists accepted_report_diff_unique
  on public.accepted_report_differences (
    company_id,
    business_date,
    period,
    stage,
    person_id,
    coalesce(shift_id, '00000000-0000-0000-0000-000000000000'::uuid),
    balance_type_id
  );

alter table public.accepted_report_differences enable row level security;

drop policy if exists accepted_diff_admin_read on public.accepted_report_differences;
create policy accepted_diff_admin_read
  on public.accepted_report_differences
  for select to authenticated
  using (company_id = public.app_company_id() and public.app_role() = 'company_admin');

grant select on public.accepted_report_differences to authenticated, service_role;

create or replace function public.admin_accept_report_difference(
  p_date date,
  p_period text,
  p_stage text,
  p_person uuid,
  p_shift uuid,
  p_type uuid
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid();
  result uuid; editor_name text; affected_name text;
begin
  if public.app_role() <> 'company_admin' or company is null or actor is null or p_date is null or p_person is null or p_type is null or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if p_period not in ('morning', 'night') or p_stage not in ('confirmer', 'cashier') then
    raise exception 'Invalid report selection';
  end if;

  select id into result
  from public.accepted_report_differences
  where company_id = company
    and business_date = p_date
    and period = p_period
    and stage = p_stage
    and person_id = p_person
    and shift_id is not distinct from p_shift
    and balance_type_id = p_type;

  if result is null then
    insert into public.accepted_report_differences(company_id, business_date, period, stage, person_id, shift_id, balance_type_id, accepted_by)
      values(company, p_date, p_period, p_stage, p_person, p_shift, p_type, actor)
      returning id into result;
  else
    update public.accepted_report_differences set accepted_by = actor, accepted_at = now() where id = result;
  end if;

  select full_name into editor_name from public.profiles where id = actor;
  select full_name into affected_name from public.profiles where id = p_person;
  insert into public.audit_events(company_id, actor_id, affected_actor_id, action, subject_id, details)
    values(company, actor, p_person, 'admin.difference_accepted', result,
      jsonb_strip_nulls(jsonb_build_object(
        'actor_name', editor_name,
        'affected_name', affected_name,
        'business_date', p_date,
        'period', p_period,
        'stage', p_stage,
        'shift_id', p_shift,
        'balance_type_id', p_type
      )));
  return result;
end $$;
revoke all on function public.admin_accept_report_difference(date, text, text, uuid, uuid, uuid) from public, anon;
grant execute on function public.admin_accept_report_difference(date, text, text, uuid, uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
