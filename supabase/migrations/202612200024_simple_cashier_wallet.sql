-- Simple cashier wallet readings. Existing shifts and review records remain intact.
begin;
alter table public.device_shifts drop constraint device_shifts_status_check;
alter table public.device_shifts add constraint device_shifts_status_check
  check (status in ('assigned','handover_review','open','closing_review','closed','finished'));

create table public.cashier_wallet_entries (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  shift_id uuid not null references public.device_shifts(id),
  balance_type_id uuid not null,
  amount numeric(20,2) not null check(amount >= 0),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  foreign key(company_id,balance_type_id) references public.balance_types(company_id,id)
);
create index cashier_wallet_entries_latest_idx on public.cashier_wallet_entries(shift_id,balance_type_id,created_at desc,id desc);
alter table public.cashier_wallet_entries enable row level security;
create policy cashier_wallet_entries_read on public.cashier_wallet_entries for select to authenticated
  using(company_id=public.app_company_id() and (public.app_role()='company_admin' or (public.app_role()='cashier' and created_by=auth.uid())));
create policy account_must_be_enabled on public.cashier_wallet_entries as restrictive for all to authenticated
  using ((select public.app_account_enabled())) with check ((select public.app_account_enabled()));
revoke all on public.cashier_wallet_entries from public, anon, authenticated;
grant select on public.cashier_wallet_entries to authenticated;
create trigger cashier_wallet_entries_immutable before update or delete on public.cashier_wallet_entries
  for each row execute function public.reject_financial_mutation();
create view public.cashier_wallet_entries_app with (security_invoker=true) as
  select id,company_id,shift_id,balance_type_id,amount::text,created_by,created_at from public.cashier_wallet_entries;
grant select on public.cashier_wallet_entries_app to authenticated;

create function public.start_simple_cashier_shift(p_assignment uuid,p_date date,p_balances jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare shift_id uuid; shift_row public.device_shifts%rowtype; item jsonb; type_id uuid; previous numeric; expected_count integer;
begin
  if public.app_role()<>'cashier' or auth.uid() is null or p_date is null or jsonb_typeof(p_balances) is distinct from 'array' then raise exception 'Invalid shift'; end if;
  shift_id := public.ensure_assigned_device_shift(p_assignment,p_date);
  select * into shift_row from public.device_shifts where id=shift_id and cashier_id=auth.uid() for update;
  if not found then raise exception 'Invalid shift'; end if;
  if shift_row.status='open' then
    if jsonb_array_length(p_balances)<>(select count(*) from public.device_shift_balances sb where sb.shift_id=shift_row.id)
      or exists(select 1 from jsonb_array_elements(p_balances) as entry where not exists(select 1 from public.device_shift_balances b where b.shift_id=shift_row.id and b.balance_type_id=(entry->>'balance_type_id')::uuid and b.opening_amount=(entry->>'amount')::numeric))
      or (select count(distinct entry->>'balance_type_id') from jsonb_array_elements(p_balances) as entry)<>jsonb_array_length(p_balances)
    then raise exception 'This shift was already started with different balances'; end if;
    return shift_id;
  end if;
  if shift_row.status <> 'assigned' or not public.app_entitled(shift_row.company_id) then raise exception 'Cannot open shift'; end if;
  select count(*) into expected_count from public.balance_types where company_id=shift_row.company_id and active and lower(trim(name)) in ('naira','voda','mtn');
  if expected_count=0 or jsonb_array_length(p_balances)<>expected_count
    or (select count(distinct entry->>'balance_type_id') from jsonb_array_elements(p_balances) as entry)<>expected_count
  then raise exception 'Enter every starting balance'; end if;
  for item in select value from jsonb_array_elements(p_balances) loop
    type_id := (item->>'balance_type_id')::uuid;
    if not exists(select 1 from public.balance_types where id=type_id and company_id=shift_row.company_id and active and lower(trim(name)) in ('naira','voda','mtn'))
      or coalesce(item->>'amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$'
    then raise exception 'Enter valid starting balances'; end if;
    select b.actual_closing into previous from public.device_shift_balances b where b.shift_id=shift_row.previous_shift_id and b.balance_type_id=type_id;
    insert into public.device_shift_balances(company_id,shift_id,balance_type_id,previous_closing,opening_amount,opening_reason)
      values(shift_row.company_id,shift_row.id,type_id,previous,(item->>'amount')::numeric(20,2),'');
  end loop;
  update public.device_shifts set status='open',started_at=now() where id=shift_row.id;
  perform public.device_audit(shift_row.company_id,shift_row.id,shift_row.cashier_id,'device.opening_submitted',
    jsonb_build_object('business_date',shift_row.business_date,'period',shift_row.period,'previous_shift_id',shift_row.previous_shift_id));
  return shift_id;
end $$;
revoke all on function public.start_simple_cashier_shift(uuid,date,jsonb) from public,anon;
grant execute on function public.start_simple_cashier_shift(uuid,date,jsonb) to authenticated;
-- Old clients cannot start shifts with removed types.
revoke execute on function public.open_device_shift(uuid,jsonb) from authenticated;

create function public.record_cashier_wallet(p_shift uuid,p_type uuid,p_amount numeric)
returns uuid language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; result uuid;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() and cashier_id=auth.uid() for update;
  if not found or public.app_role()<>'cashier' or s.status<>'open' or not public.app_entitled(s.company_id) then raise exception 'This shift is not open'; end if;
  if p_amount is null or p_amount::text in ('NaN','Infinity','-Infinity') or p_amount<0 or p_amount<>round(p_amount,2) or p_amount>=1000000000000000000
    or not exists(select 1 from public.device_shift_balances b where b.shift_id=s.id and b.balance_type_id=p_type)
  then raise exception 'Enter a valid wallet balance'; end if;
  insert into public.cashier_wallet_entries(company_id,shift_id,balance_type_id,amount,created_by)
    values(s.company_id,s.id,p_type,p_amount,auth.uid()) returning id into result;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.wallet_recorded',jsonb_build_object('balance_type_id',p_type,'amount',p_amount::text));
  return result;
end $$;
revoke all on function public.record_cashier_wallet(uuid,uuid,numeric) from public,anon;
grant execute on function public.record_cashier_wallet(uuid,uuid,numeric) to authenticated;

create function public.finish_simple_cashier_shift(p_shift uuid)
returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; b public.device_shift_balances%rowtype; last_amount numeric;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() and cashier_id=auth.uid() for update;
  if not found or public.app_role()<>'cashier' or not public.app_entitled(s.company_id) then raise exception 'This shift is not available'; end if;
  if s.status='finished' then return; end if;
  if s.status<>'open' then raise exception 'This shift is not open'; end if;
  if not exists(select 1 from public.device_shift_balances where shift_id=s.id) then raise exception 'No starting balances were recorded'; end if;
  for b in select sb.* from public.device_shift_balances sb join public.balance_types bt on bt.id=sb.balance_type_id where sb.shift_id=s.id and lower(trim(bt.name)) in ('naira','voda','mtn') order by sb.balance_type_id for update of sb loop
    select amount into last_amount from public.cashier_wallet_entries where shift_id=s.id and balance_type_id=b.balance_type_id order by created_at desc,id desc limit 1;
    if last_amount is null then raise exception 'Enter the money left for each type before finishing'; end if;
    update public.device_shift_balances set actual_closing=last_amount where id=b.id;
  end loop;
  update public.device_shifts set status='finished',ended_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.shift_finished',jsonb_build_object('business_date',s.business_date,'period',s.period));
end $$;
revoke all on function public.finish_simple_cashier_shift(uuid) from public,anon;
grant execute on function public.finish_simple_cashier_shift(uuid) to authenticated;
-- One database-side calculation avoids silently truncating shift totals.
create function public.simple_cashier_wallet_summary(p_date date, p_shift uuid default null)
returns table(shift_id uuid,balance_type_id uuid,opening text,received text,last_wallet text,wallet_recorded_at timestamptz,cashier_entered boolean)
language plpgsql stable security definer set search_path='' as $$
declare company uuid:=public.app_company_id(); role_name text:=public.app_role();
begin
  if company is null or p_date is null or role_name not in ('company_admin','cashier') then raise exception 'Not allowed'; end if;
  return query
  select s.id,b.balance_type_id,b.opening_amount::text,coalesce(transfers.total,0)::text,
    case when s.status in ('finished','closed') then b.actual_closing::text
      when reading.created_at is not null and (transfers.last_at is null or reading.created_at>=transfers.last_at) then reading.amount::text
      else transfers.last_amount::text end,
    case when s.status in ('finished','closed') then s.ended_at
      when reading.created_at is not null and (transfers.last_at is null or reading.created_at>=transfers.last_at) then reading.created_at
      else transfers.last_at end,
    (reading.created_at is not null)
  from public.device_shifts s
  join public.device_shift_balances b on b.shift_id=s.id
  left join lateral (
    select sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount)) as total,
      (array_agg(a.recipient_after order by a.created_at desc,a.id desc) filter (where a.recipient_after is not null))[1] as last_amount,
      max(a.created_at) filter (where a.recipient_after is not null) as last_at
    from public.allocations a where a.device_shift_id=s.id and a.balance_type_id=b.balance_type_id
      and (exists(select 1 from public.acknowledgements k where k.allocation_id=a.id and k.status='received')
        or (not exists(select 1 from public.acknowledgements k where k.allocation_id=a.id)
          and (select r.status from public.transfer_responses r where r.allocation_id=a.id order by r.created_at desc,r.id desc limit 1) in ('confirmed','recorded')))
  ) transfers on true
  left join lateral (select w.amount,w.created_at from public.cashier_wallet_entries w where w.shift_id=s.id and w.balance_type_id=b.balance_type_id order by w.created_at desc,w.id desc limit 1) reading on true
  where s.company_id=company and s.business_date=p_date and (p_shift is null or s.id=p_shift)
    and (role_name='company_admin' or s.cashier_id=auth.uid());
end $$;
revoke all on function public.simple_cashier_wallet_summary(date,uuid) from public,anon;
grant execute on function public.simple_cashier_wallet_summary(date,uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
