-- Explicit opening and closing balances reported by confirmers and cashiers.
begin;

create table public.reported_shift_balances (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  actor_id uuid not null references public.profiles(id),
  business_date date not null,
  period text not null check (period in ('morning', 'night')),
  device_id uuid,
  balance_type_id uuid not null,
  opening_amount numeric(20,2) check (opening_amount >= 0),
  closing_amount numeric(20,2) check (closing_amount >= 0),
  updated_at timestamptz not null default now(),
  foreign key (company_id, device_id) references public.devices(company_id,id),
  foreign key (company_id, balance_type_id) references public.balance_types(company_id,id),
  unique nulls not distinct (company_id, actor_id, business_date, period, device_id, balance_type_id)
);
create index reported_shift_balances_day_idx on public.reported_shift_balances(company_id,business_date,period,device_id);
alter table public.reported_shift_balances enable row level security;
create policy reported_shift_balances_read on public.reported_shift_balances
  for select to authenticated using (
    company_id = public.app_company_id() and
    (public.app_role() = 'company_admin' or actor_id = auth.uid())
  );
grant select on public.reported_shift_balances to authenticated;

create function public.save_reported_shift_balances(
  p_date date, p_period text, p_device uuid, p_lines jsonb
) returns void language plpgsql security definer set search_path = '' as $$
declare
  company uuid := public.app_company_id();
  role_name text := public.app_role();
  line jsonb;
  type_id uuid;
  opening_value numeric(20,2);
  closing_value numeric(20,2);
begin
  if role_name not in ('confirmer', 'cashier') or not public.app_entitled(company)
     or p_period not in ('morning', 'night') or p_date is null
     or p_lines is null or jsonb_typeof(p_lines) <> 'array'
  then raise exception 'Invalid shift balance report'; end if;
  if role_name = 'confirmer' and p_device is not null
  then raise exception 'Confirmers report balances without a device'; end if;
  if role_name = 'cashier' and (
    p_device is null or not exists (
      select 1 from public.device_shift_assignments a
      where a.company_id = company and a.device_id = p_device and a.period = p_period and a.cashier_id = auth.uid()
    ) and not exists (
      select 1 from public.device_shifts s
      where s.company_id = company and s.device_id = p_device and s.period = p_period
        and s.cashier_id = auth.uid() and s.business_date = p_date
    )
  ) then raise exception 'This device shift is not assigned to you'; end if;

  for line in select value from jsonb_array_elements(p_lines)
  loop
    if jsonb_typeof(line) <> 'object' or line->>'balance_type_id' is null
    then raise exception 'Invalid balance type'; end if;
    type_id := (line->>'balance_type_id')::uuid;
    if not exists (select 1 from public.balance_types where id = type_id and company_id = company)
    then raise exception 'Invalid balance type'; end if;
    opening_value := nullif(line->>'opening_amount','')::numeric(20,2);
    closing_value := nullif(line->>'closing_amount','')::numeric(20,2);
    if opening_value < 0 or closing_value < 0 then raise exception 'Balances cannot be negative'; end if;
    insert into public.reported_shift_balances(
      company_id,actor_id,business_date,period,device_id,balance_type_id,opening_amount,closing_amount
    ) values (company,auth.uid(),p_date,p_period,p_device,type_id,opening_value,closing_value)
    on conflict (company_id,actor_id,business_date,period,device_id,balance_type_id)
    do update set opening_amount = excluded.opening_amount,
      closing_amount = excluded.closing_amount, updated_at = now();
  end loop;
end $$;

revoke all on function public.save_reported_shift_balances(date,text,uuid,jsonb) from public;
grant execute on function public.save_reported_shift_balances(date,text,uuid,jsonb) to authenticated;

commit;
