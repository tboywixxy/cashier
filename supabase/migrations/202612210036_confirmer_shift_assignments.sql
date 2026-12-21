-- Optional standing shift availability for confirmers. No rows means both shifts for legacy members.
begin;

create table public.confirmer_shift_assignments (
  company_id uuid not null references public.companies(id),
  confirmer_id uuid not null references public.profiles(id) on delete cascade,
  period text not null check (period in ('morning','night')),
  assigned_by uuid not null references public.profiles(id),
  assigned_at timestamptz not null default now(),
  primary key (company_id,confirmer_id,period)
);
alter table public.confirmer_shift_assignments enable row level security;
create policy confirmer_shift_assignments_read on public.confirmer_shift_assignments
  for select to authenticated using (
    company_id = public.app_company_id() and
    (public.app_role() = 'company_admin' or confirmer_id = auth.uid())
  );
grant select on public.confirmer_shift_assignments to authenticated;

create function public.set_confirmer_shift_assignments(p_confirmer uuid,p_periods text[])
returns void language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role() <> 'company_admin' or not public.app_entitled(company)
    or p_periods is null or pg_catalog.cardinality(p_periods) < 1
    or not (p_periods <@ array['morning','night']::text[])
    or exists (select 1 from unnest(p_periods) period_name where period_name is null)
    or not exists (select 1 from public.profiles where id=p_confirmer and company_id=company and role='confirmer' and active)
  then raise exception 'Invalid confirmer shift assignment'; end if;
  delete from public.confirmer_shift_assignments
    where company_id=company and confirmer_id=p_confirmer and period <> all(p_periods);
  insert into public.confirmer_shift_assignments(company_id,confirmer_id,period,assigned_by)
    select company,p_confirmer,period_name,auth.uid() from (select distinct unnest(p_periods) as period_name) periods
    on conflict (company_id,confirmer_id,period) do nothing;
end $$;
revoke all on function public.set_confirmer_shift_assignments(uuid,text[]) from public;
grant execute on function public.set_confirmer_shift_assignments(uuid,text[]) to authenticated;

commit;
