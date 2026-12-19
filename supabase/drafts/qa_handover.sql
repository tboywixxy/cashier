-- DRAFT ONLY: not safe to deploy until classification activation, UI and all
-- reporting paths are integrated and tested together.
begin;
create table public.qa_verified_shift_openings (
  company_id uuid not null references public.companies(id),
  shift_id uuid not null references public.device_shifts(id),
  actor_id uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  primary key(company_id,shift_id)
);
alter table public.qa_verified_shift_openings enable row level security;
revoke all on public.qa_verified_shift_openings from public,anon,authenticated;
create trigger qa_verified_opening_immutable before update or delete on public.qa_verified_shift_openings
  for each row execute function public.reject_financial_mutation();

-- A later real shift clears the verification requirement only after a cashier
-- submits a separately explained, manually verified opening for every type.
create function public.draft_handover_needs_verification(p_shift uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.device_shifts s
    join public.device_shifts qa on qa.company_id=s.company_id and qa.device_id=s.device_id
      and (qa.business_date,case qa.period when 'morning' then 0 else 1 end)
        < (s.business_date,case s.period when 'morning' then 0 else 1 end)
    join public.qa_record_classifications q on q.company_id=qa.company_id and q.target_kind='shift' and q.target_id=qa.id
    where s.id=p_shift and not exists (
      select 1 from public.qa_verified_shift_openings v
      join public.device_shifts vs on vs.id=v.shift_id and vs.company_id=v.company_id
      where vs.company_id=s.company_id and vs.device_id=s.device_id
        and (vs.business_date,case vs.period when 'morning' then 0 else 1 end)
          > (qa.business_date,case qa.period when 'morning' then 0 else 1 end)
        and (vs.business_date,case vs.period when 'morning' then 0 else 1 end)
          < (s.business_date,case s.period when 'morning' then 0 else 1 end)
    )
  )
$$;
revoke all on function public.draft_handover_needs_verification(uuid) from public,anon,authenticated;

create or replace function public.device_handover(p_shift uuid) returns table(balance_type_id uuid,previous_closing text)
language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id();
  if not found or not public.app_account_enabled() or (s.cashier_id<>auth.uid() and public.app_role()<>'company_admin') then raise exception 'Not allowed'; end if;
  if public.draft_handover_needs_verification(s.id) then return; end if;
  return query select b.balance_type_id,b.actual_closing::text from public.device_shift_balances b where b.shift_id=s.previous_shift_id;
end $$;

create or replace function public.open_device_shift(p_shift uuid,p_balances jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; item jsonb; t uuid; entered numeric(20,2); previous numeric(20,2); explanation text; expected_count int; needs_verify boolean;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or s.cashier_id<>auth.uid() or public.app_role()<>'cashier' or not public.app_account_enabled() or s.status<>'assigned' or not public.app_entitled(s.company_id) then raise exception 'Cannot open shift'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(s.device_id::text,1));
  needs_verify := public.draft_handover_needs_verification(s.id);
  if jsonb_typeof(p_balances)<>'array' then raise exception 'Enter opening balances'; end if;
  select count(*) into expected_count from public.balance_types where company_id=s.company_id and active;
  if expected_count=0 or jsonb_array_length(p_balances)<>expected_count then raise exception 'Enter every opening balance'; end if;
  for item in select value from jsonb_array_elements(p_balances) loop
    t := (item->>'balance_type_id')::uuid;
    if not exists(select 1 from public.balance_types where id=t and company_id=s.company_id and active)
      or coalesce(item->>'amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$'
    then raise exception 'Invalid opening balance'; end if;
    entered := (item->>'amount')::numeric(20,2);
    explanation := trim(coalesce(item->>'reason',''));
    if needs_verify and (length(explanation)<12 or length(explanation)>500) then raise exception 'Verify each opening balance and explain how it was verified'; end if;
    if not needs_verify then select actual_closing into previous from public.device_shift_balances where shift_id=s.previous_shift_id and balance_type_id=t; else previous := null; end if;
    insert into public.device_shift_balances(company_id,shift_id,balance_type_id,previous_closing,opening_amount,opening_reason)
      values(s.company_id,s.id,t,previous,entered,explanation);
  end loop;
  if needs_verify then
    insert into public.qa_verified_shift_openings(company_id,shift_id,actor_id) values(s.company_id,s.id,auth.uid());
    perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.opening_verified',jsonb_build_object('balances',p_balances));
  end if;
  update public.device_shifts set status='open',started_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.opening_submitted',jsonb_build_object('business_date',s.business_date,'period',s.period,'previous_shift_id',s.previous_shift_id));
end $$;
commit;
