-- Staff report their own received and remaining money. Reports never create transfers.
begin;
create table public.staff_daily_money_reports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  actor_id uuid not null references public.profiles(id),
  shift_id uuid references public.device_shifts(id),
  business_date date not null,
  balance_type_id uuid not null,
  received numeric(20,2) not null check(received >= 0),
  remaining numeric(20,2) not null check(remaining >= 0),
  created_at timestamptz not null default now(),
  foreign key(company_id,balance_type_id) references public.balance_types(company_id,id)
);
create index staff_money_report_latest on public.staff_daily_money_reports(company_id,business_date,actor_id,shift_id,balance_type_id,created_at desc,id desc);
alter table public.staff_daily_money_reports enable row level security;
create policy staff_money_report_read on public.staff_daily_money_reports for select to authenticated using
  (company_id=public.app_company_id() and (public.app_role()='company_admin' or (public.app_role() in ('confirmer','cashier') and actor_id=auth.uid())));
create policy account_must_be_enabled on public.staff_daily_money_reports as restrictive for all to authenticated
  using ((select public.app_account_enabled())) with check ((select public.app_account_enabled()));
revoke all on public.staff_daily_money_reports from public,anon,authenticated;
grant select on public.staff_daily_money_reports to authenticated;
create trigger staff_money_report_immutable before update or delete on public.staff_daily_money_reports for each row execute function public.reject_financial_mutation();

create function public.record_staff_daily_money(p_date date,p_shift uuid,p_type uuid,p_received numeric,p_remaining numeric)
returns uuid language plpgsql security definer set search_path='' as $$
declare company uuid:=public.app_company_id(); actor uuid:=auth.uid(); role_name text:=public.app_role(); result uuid; s public.device_shifts%rowtype;
begin
  if company is null or actor is null or p_date is null or role_name not in ('confirmer','cashier') or not public.app_entitled(company) then raise exception 'Not allowed'; end if;
  if p_received is null or p_received::text in ('NaN','Infinity','-Infinity') or p_received<0 or p_received<>round(p_received,2) or p_received>=1000000000000000000
    or p_remaining is null or p_remaining::text in ('NaN','Infinity','-Infinity') or p_remaining<0 or p_remaining<>round(p_remaining,2) or p_remaining>=1000000000000000000
  then raise exception 'Enter valid amounts'; end if;
  if not exists(select 1 from public.balance_types where id=p_type and company_id=company and (active or role_name='cashier') and lower(trim(name)) in ('naira','voda','mtn')) then raise exception 'Choose Naira, Voda or MTN'; end if;
  if role_name='confirmer' and p_shift is not null then raise exception 'Invalid report'; end if;
  if role_name='cashier' then
    select * into s from public.device_shifts where id=p_shift and company_id=company and cashier_id=actor and business_date=p_date for update;
    if not found or s.status<>'open' or not exists(select 1 from public.device_shift_balances b where b.shift_id=s.id and b.balance_type_id=p_type) then raise exception 'This shift is not open'; end if;
    perform public.record_cashier_wallet(p_shift,p_type,p_remaining);
  end if;
  insert into public.staff_daily_money_reports(company_id,actor_id,shift_id,business_date,balance_type_id,received,remaining)
    values(company,actor,p_shift,p_date,p_type,p_received,p_remaining) returning id into result;
  perform public.device_audit(company,result,actor,'staff.money_reported',jsonb_build_object('business_date',p_date,'shift_id',p_shift,'balance_type_id',p_type,'received',p_received::text,'remaining',p_remaining::text));
  return result;
end $$;
revoke all on function public.record_staff_daily_money(date,uuid,uuid,numeric,numeric) from public,anon;
grant execute on function public.record_staff_daily_money(date,uuid,uuid,numeric,numeric) to authenticated;

create function public.staff_daily_money_summary(p_date date,p_shift uuid default null)
returns table(actor_id uuid,shift_id uuid,balance_type_id uuid,received text,remaining text,reported_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
declare company uuid:=public.app_company_id(); role_name text:=public.app_role();
begin
  if company is null or p_date is null or role_name not in ('company_admin','confirmer','cashier') then raise exception 'Not allowed'; end if;
  return query select distinct on (r.actor_id,r.shift_id,r.balance_type_id)
    r.actor_id,r.shift_id,r.balance_type_id,r.received::text,r.remaining::text,r.created_at
    from public.staff_daily_money_reports r where r.company_id=company and r.business_date=p_date
      and (p_shift is null or r.shift_id=p_shift) and (role_name='company_admin' or r.actor_id=auth.uid())
    order by r.actor_id,r.shift_id,r.balance_type_id,r.created_at desc,r.id desc;
end $$;
revoke all on function public.staff_daily_money_summary(date,uuid) from public,anon;
grant execute on function public.staff_daily_money_summary(date,uuid) to authenticated;

create function public.cashier_transfer_totals(p_date date)
returns table(confirmer_id uuid,cashier_id uuid,balance_type_id uuid,amount text)
language plpgsql stable security definer set search_path='' as $$
declare company uuid:=public.app_company_id(); role_name text:=public.app_role();
begin
  if company is null or p_date is null or role_name not in ('company_admin','confirmer') then raise exception 'Not allowed'; end if;
  return query select a.created_by,a.cashier_id,a.balance_type_id,
    sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount))::text
    from public.allocations a where a.company_id=company and a.business_date=p_date
      and (role_name='company_admin' or a.created_by=auth.uid())
    group by a.created_by,a.cashier_id,a.balance_type_id;
end $$;
revoke all on function public.cashier_transfer_totals(date) from public,anon;
grant execute on function public.cashier_transfer_totals(date) to authenticated;

create or replace function public.record_simple_funding(p_request uuid,p_confirmer uuid,p_date date,p_type uuid,p_amount numeric,p_before numeric,p_after numeric)
returns uuid language plpgsql security definer set search_path='' as $$
declare company uuid:=public.app_company_id(); actor uuid:=auth.uid(); result uuid; previous public.funding_requests%rowtype;
  request_data jsonb:=jsonb_build_object('confirmer',p_confirmer,'date',p_date,'type',p_type,'amount',p_amount,'before',p_before,'after',p_after);
begin
  if public.app_role()<>'company_admin' or company is null or actor is null or p_request is null or p_date is null or not public.app_entitled(company) then raise exception 'Not allowed'; end if;
  if p_amount is null or p_amount::text in ('NaN','Infinity','-Infinity') or p_amount<=0 or p_amount<>round(p_amount,2) or p_amount>=1000000000000000000
    or (p_before is not null and (p_before::text in ('NaN','Infinity','-Infinity') or p_before<0 or p_before<>round(p_before,2) or p_before>=1000000000000000000))
    or (p_after is not null and (p_after::text in ('NaN','Infinity','-Infinity') or p_after<0 or p_after<>round(p_after,2) or p_after>=1000000000000000000)) then raise exception 'Enter valid amounts'; end if;
  if not exists(select 1 from public.balance_types where id=p_type and company_id=company and active and lower(trim(name)) in ('naira','voda','mtn')) then raise exception 'Choose Naira, Voda or MTN'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text || p_request::text,4));
  select * into previous from public.funding_requests where actor_id=actor and request_id=p_request;
  if found then
    if previous.company_id<>company or previous.payload is distinct from request_data then raise exception 'This submission was already used with different details'; end if;
    return previous.funding_id;
  end if;
  insert into public.fundings(company_id,confirmer_id,balance_type_id,business_date,amount,created_by,recipient_before,recipient_after)
    values(company,p_confirmer,p_type,p_date,p_amount,actor,p_before,p_after) returning id into result;
  insert into public.transfer_responses(company_id,funding_id,status,actor_id) values(company,result,'recorded',actor);
  insert into public.funding_requests(company_id,actor_id,request_id,payload,funding_id) values(company,actor,p_request,request_data,result);
  return result;
end $$;

create or replace function public.record_simple_allocation(p_request uuid,p_assignment uuid,p_date date,p_type uuid,p_amount numeric,p_before numeric,p_after numeric)
returns uuid language plpgsql security definer set search_path='' as $$
declare company uuid:=public.app_company_id(); actor uuid:=auth.uid(); shift_id uuid; shift_row public.device_shifts%rowtype;
  result uuid; previous public.allocation_requests%rowtype;
  request_data jsonb:=jsonb_build_object('assignment',p_assignment,'date',p_date,'type',p_type,'amount',p_amount,'before',p_before,'after',p_after);
begin
  if public.app_role()<>'confirmer' or company is null or actor is null or p_request is null or p_date is null or not public.app_entitled(company) then raise exception 'Not allowed'; end if;
  if p_amount is null or p_amount::text in ('NaN','Infinity','-Infinity') or p_amount<=0 or p_amount<>round(p_amount,2) or p_amount>=1000000000000000000
    or (p_before is not null and (p_before::text in ('NaN','Infinity','-Infinity') or p_before<0 or p_before<>round(p_before,2) or p_before>=1000000000000000000))
    or (p_after is not null and (p_after::text in ('NaN','Infinity','-Infinity') or p_after<0 or p_after<>round(p_after,2) or p_after>=1000000000000000000)) then raise exception 'Enter valid amounts'; end if;
  if not exists(select 1 from public.balance_types where id=p_type and company_id=company and active and lower(trim(name)) in ('naira','voda','mtn')) then raise exception 'Choose Naira, Voda or MTN'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text || p_request::text,3));
  select * into previous from public.allocation_requests where actor_id=actor and request_id=p_request;
  if found then
    if previous.company_id<>company or previous.payload is distinct from request_data then raise exception 'This submission was already used with different details'; end if;
    return previous.allocation_id;
  end if;
  shift_id:=public.ensure_assigned_device_shift(p_assignment,p_date);
  select * into shift_row from public.device_shifts where id=shift_id;
  if shift_row.status not in ('assigned','handover_review','open') then raise exception 'This shift is closed to allocations'; end if;
  insert into public.allocations(company_id,cashier_id,business_date,device_shift_id,balance_type_id,amount,created_by,recipient_before,recipient_after)
    values(shift_row.company_id,shift_row.cashier_id,p_date,shift_id,p_type,p_amount,actor,p_before,p_after) returning id into result;
  insert into public.transfer_responses(company_id,allocation_id,status,actor_id) values(company,result,'recorded',actor);
  insert into public.allocation_requests(company_id,actor_id,request_id,payload,allocation_id) values(company,actor,p_request,request_data,result);
  return result;
end $$;

create or replace function public.finish_simple_cashier_shift(p_shift uuid)
returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; b public.device_shift_balances%rowtype; last_amount numeric;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() and cashier_id=auth.uid() for update;
  if not found or public.app_role()<>'cashier' or not public.app_entitled(s.company_id) then raise exception 'This shift is not available'; end if;
  if s.status='finished' then return; end if;
  if s.status<>'open' then raise exception 'This shift is not open'; end if;
  if not exists(select 1 from public.device_shift_balances where shift_id=s.id) then raise exception 'No starting balances were recorded'; end if;
  for b in select sb.* from public.device_shift_balances sb join public.balance_types bt on bt.id=sb.balance_type_id where sb.shift_id=s.id and lower(trim(bt.name)) in ('naira','voda','mtn') order by sb.balance_type_id for update of sb loop
    if not exists(select 1 from public.staff_daily_money_reports r where r.shift_id=s.id and r.actor_id=auth.uid() and r.balance_type_id=b.balance_type_id) then raise exception 'Enter money received and money left for each type before finishing'; end if;
    select remaining into last_amount from public.staff_daily_money_reports where shift_id=s.id and actor_id=auth.uid() and balance_type_id=b.balance_type_id order by created_at desc,id desc limit 1;
    if last_amount is null then raise exception 'Enter the money left for each type before finishing'; end if;
    update public.device_shift_balances set actual_closing=last_amount where id=b.id;
  end loop;
  update public.device_shifts set status='finished',ended_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.shift_finished',jsonb_build_object('business_date',s.business_date,'period',s.period));
end $$;

create or replace function public.simple_cashier_wallet_summary(p_date date, p_shift uuid default null)
returns table(shift_id uuid,balance_type_id uuid,opening text,received text,last_wallet text,wallet_recorded_at timestamptz,cashier_entered boolean)
language plpgsql stable security definer set search_path='' as $$
declare company uuid:=public.app_company_id(); role_name text:=public.app_role();
begin
  if company is null or p_date is null or role_name not in ('company_admin','cashier') then raise exception 'Not allowed'; end if;
  return query
  select s.id,b.balance_type_id,b.opening_amount::text,coalesce(transfers.total,0)::text,
    case when s.status in ('finished','closed') then b.actual_closing::text
      when report.created_at is not null then report.remaining::text
      when reading.created_at is not null then reading.amount::text
      else null end,
    case when s.status in ('finished','closed') then s.ended_at
      when report.created_at is not null then report.created_at
      when reading.created_at is not null then reading.created_at
      else null end,
    (reading.created_at is not null)
  from public.device_shifts s
  join public.device_shift_balances b on b.shift_id=s.id
  left join lateral (
    select sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount)) as total
    from public.allocations a where a.device_shift_id=s.id and a.balance_type_id=b.balance_type_id
      and (exists(select 1 from public.acknowledgements k where k.allocation_id=a.id and k.status='received')
        or (not exists(select 1 from public.acknowledgements k where k.allocation_id=a.id)
          and (select r.status from public.transfer_responses r where r.allocation_id=a.id order by r.created_at desc,r.id desc limit 1) in ('confirmed','recorded')))
  ) transfers on true
  left join lateral (select w.amount,w.created_at from public.cashier_wallet_entries w where w.shift_id=s.id and w.balance_type_id=b.balance_type_id order by w.created_at desc,w.id desc limit 1) reading on true
  left join lateral (select r.remaining,r.created_at from public.staff_daily_money_reports r where r.shift_id=s.id and r.actor_id=s.cashier_id and r.balance_type_id=b.balance_type_id order by r.created_at desc,r.id desc limit 1) report on true
  where s.company_id=company and s.business_date=p_date and (p_shift is null or s.id=p_shift)
    and (role_name='company_admin' or s.cashier_id=auth.uid());
end $$;
notify pgrst, 'reload schema';
commit;
