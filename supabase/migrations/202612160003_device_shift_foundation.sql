-- Additive device/shift foundation. Existing cashier reports, allocations, and
-- audit events are retained and are not automatically attributed to devices.
-- Review before applying to any environment containing real data.
create table public.devices (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  name text not null check (length(trim(name)) between 1 and 80),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (company_id, name), unique (company_id, id)
);
create table public.device_shifts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  device_id uuid not null,
  cashier_id uuid not null references public.profiles(id),
  business_date date not null,
  period text not null check (period in ('morning', 'night')),
  status text not null default 'assigned' check (status in ('assigned','handover_review','open','closing_review','closed')),
  assigned_by uuid not null references public.profiles(id),
  assigned_at timestamptz not null default now(),
  started_at timestamptz,
  ended_at timestamptz,
  unique (company_id, device_id, business_date, period),
  foreign key (company_id, device_id) references public.devices(company_id,id)
);
create unique index device_one_active_shift on public.device_shifts(device_id) where status in ('handover_review','open','closing_review');
create table public.device_shift_balances (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  shift_id uuid not null references public.device_shifts(id),
  balance_type_id uuid not null,
  previous_closing numeric(20,2),
  opening_amount numeric(20,2) not null check (opening_amount >= 0),
  opening_reason text not null default '',
  opening_reviewed_by uuid references public.profiles(id),
  opening_reviewed_at timestamptz,
  opening_review_note text not null default '',
  expected_closing numeric(20,2),
  actual_closing numeric(20,2),
  closing_reason text not null default '',
  closing_reviewed_by uuid references public.profiles(id),
  closing_reviewed_at timestamptz,
  closing_review_note text not null default '',
  unique (shift_id,balance_type_id),
  foreign key (company_id,balance_type_id) references public.balance_types(company_id,id)
);
create table public.device_shift_movements (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  shift_id uuid not null references public.device_shifts(id),
  balance_type_id uuid not null,
  category text not null check (category in ('sent_out','sale_payment','fee','other','correction')),
  direction text not null check (direction in ('increase','decrease')),
  amount numeric(20,2) not null check (amount > 0),
  note text not null check (length(trim(note)) > 0),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  foreign key (company_id,balance_type_id) references public.balance_types(company_id,id)
);
create trigger no_device_movement_change before update or delete on public.device_shift_movements for each row execute function public.reject_financial_mutation();

alter table public.devices enable row level security;
alter table public.device_shifts enable row level security;
alter table public.device_shift_balances enable row level security;
alter table public.device_shift_movements enable row level security;
create policy devices_read on public.devices for select to authenticated using (company_id=public.app_company_id() and public.app_role() in ('company_admin','confirmer','cashier'));
create policy device_shifts_read on public.device_shifts for select to authenticated using (company_id=public.app_company_id() and (public.app_role() in ('company_admin','confirmer') or cashier_id=auth.uid()));
create policy device_balances_read on public.device_shift_balances for select to authenticated using (company_id=public.app_company_id() and exists(select 1 from public.device_shifts s where s.id=shift_id));
create policy device_movements_read on public.device_shift_movements for select to authenticated using (company_id=public.app_company_id() and exists(select 1 from public.device_shifts s where s.id=shift_id));
grant select on public.devices,public.device_shifts,public.device_shift_balances,public.device_shift_movements to authenticated;
create view public.device_shift_balances_app with (security_invoker=true) as select id,company_id,shift_id,balance_type_id,previous_closing::text,opening_amount::text,opening_reason,opening_reviewed_by,opening_reviewed_at,opening_review_note,expected_closing::text,actual_closing::text,closing_reason,closing_reviewed_by,closing_reviewed_at,closing_review_note from public.device_shift_balances;
create view public.device_shift_movements_app with (security_invoker=true) as select id,company_id,shift_id,balance_type_id,category,direction,amount::text,note,created_by,created_at from public.device_shift_movements;
grant select on public.device_shift_balances_app,public.device_shift_movements_app to authenticated;

create function public.device_audit(p_company uuid,p_shift uuid,p_cashier uuid,p_action text,p_details jsonb) returns void language plpgsql security definer set search_path='' as $$
begin
  insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
  values(p_company,auth.uid(),p_cashier,p_action,p_shift,coalesce(p_details,'{}'::jsonb) || jsonb_build_object('actor_name',(select full_name from public.profiles where id=auth.uid())));
end $$;
revoke all on function public.device_audit(uuid,uuid,uuid,text,jsonb) from public;

create function public.add_device(p_name text) returns uuid language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id(); result uuid;
begin
  if public.app_role() <> 'company_admin' or not public.app_entitled(company) then raise exception 'Not allowed'; end if;
  insert into public.devices(company_id,name) values(company,trim(p_name)) returning id into result;
  perform public.device_audit(company,result,null,'device.created',jsonb_build_object('name',trim(p_name)));
  return result;
end $$;
create function public.assign_device_shift(p_device uuid,p_cashier uuid,p_date date,p_period text) returns uuid language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id(); result uuid;
begin
  if public.app_role() <> 'company_admin' or not public.app_entitled(company) then raise exception 'Not allowed'; end if;
  if p_date is null or p_period not in ('morning','night') or not exists(select 1 from public.devices where id=p_device and company_id=company and active) or not exists(select 1 from public.profiles where id=p_cashier and company_id=company and role='cashier' and active) then raise exception 'Invalid shift assignment'; end if;
  insert into public.device_shifts(company_id,device_id,cashier_id,business_date,period,assigned_by) values(company,p_device,p_cashier,p_date,p_period,auth.uid()) returning id into result;
  perform public.device_audit(company,result,p_cashier,'device.shift_assigned',jsonb_build_object('business_date',p_date,'period',p_period,'device_id',p_device));
  return result;
end $$;
revoke all on function public.add_device(text),public.assign_device_shift(uuid,uuid,date,text) from public;
grant execute on function public.add_device(text),public.assign_device_shift(uuid,uuid,date,text) to authenticated;

create function public.open_device_shift(p_shift uuid,p_balances jsonb) returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; prior public.device_shifts%rowtype; item jsonb; t uuid; entered numeric(20,2); previous numeric(20,2); explanation text; expected_count int;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or s.cashier_id <> auth.uid() or public.app_role() <> 'cashier' or s.status <> 'assigned' or not public.app_entitled(s.company_id) then raise exception 'Cannot open shift'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(s.device_id::text,1));
  select * into prior from public.device_shifts where device_id=s.device_id and company_id=s.company_id and business_date=case when s.period='morning' then s.business_date-1 else s.business_date end and period=case when s.period='morning' then 'night' else 'morning' end;
  if prior.id is not null and prior.status <> 'closed' then raise exception 'Previous shift must be reviewed and closed'; end if;
  if exists(select 1 from public.device_shifts where device_id=s.device_id and status in ('handover_review','open','closing_review')) then raise exception 'Another shift is active'; end if;
  if jsonb_typeof(p_balances) <> 'array' then raise exception 'Enter opening balances'; end if;
  select count(*) into expected_count from public.balance_types where company_id=s.company_id and active;
  if expected_count=0 or jsonb_array_length(p_balances) <> expected_count then raise exception 'Enter every opening balance'; end if;
  for item in select value from jsonb_array_elements(p_balances) loop
    t := (item->>'balance_type_id')::uuid;
    if not exists(select 1 from public.balance_types where id=t and company_id=s.company_id and active) or coalesce(item->>'amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$' then raise exception 'Invalid opening balance'; end if;
    entered := (item->>'amount')::numeric(20,2); explanation := trim(coalesce(item->>'reason',''));
    previous := null;
    if prior.id is not null then select actual_closing into previous from public.device_shift_balances where shift_id=prior.id and balance_type_id=t; end if;
    if (previous is null or previous <> entered) and explanation='' then raise exception 'Explain missing or different handover'; end if;
    insert into public.device_shift_balances(company_id,shift_id,balance_type_id,previous_closing,opening_amount,opening_reason) values(s.company_id,s.id,t,previous,entered,explanation);
  end loop;
  update public.device_shifts set status=case when exists(select 1 from public.device_shift_balances where shift_id=s.id and (previous_closing is null or previous_closing<>opening_amount)) then 'handover_review' else 'open' end,started_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.opening_submitted',jsonb_build_object('business_date',s.business_date,'period',s.period));
end $$;

create function public.review_device_shift(p_shift uuid,p_note text) returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or public.app_role() <> 'confirmer' or not public.app_entitled(s.company_id) or s.status not in ('handover_review','closing_review') then raise exception 'Cannot review shift'; end if;
  if length(trim(coalesce(p_note,'')))=0 and exists(select 1 from public.device_shift_balances b where b.shift_id=s.id and ((s.status='handover_review' and (b.previous_closing is null or b.previous_closing<>b.opening_amount)) or (s.status='closing_review' and b.expected_closing<>b.actual_closing))) then raise exception 'Review note required for a difference'; end if;
  if s.status='handover_review' then
    update public.device_shift_balances set opening_reviewed_by=auth.uid(),opening_reviewed_at=now(),opening_review_note=trim(coalesce(p_note,'')) where shift_id=s.id;
    update public.device_shifts set status='open' where id=s.id;
  else
    update public.device_shift_balances set closing_reviewed_by=auth.uid(),closing_reviewed_at=now(),closing_review_note=trim(coalesce(p_note,'')) where shift_id=s.id;
    update public.device_shifts set status='closed' where id=s.id;
  end if;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.shift_reviewed',jsonb_build_object('stage',s.status,'note',trim(coalesce(p_note,''))));
end $$;

create function public.record_device_movement(p_shift uuid,p_type uuid,p_category text,p_direction text,p_amount numeric,p_note text) returns uuid language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; result uuid;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or s.cashier_id<>auth.uid() or public.app_role()<>'cashier' or s.status<>'open' or not public.app_entitled(s.company_id) then raise exception 'Cannot record movement'; end if;
  if not exists(select 1 from public.device_shift_balances where shift_id=s.id and balance_type_id=p_type) or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then raise exception 'Invalid movement'; end if;
  insert into public.device_shift_movements(company_id,shift_id,balance_type_id,category,direction,amount,note,created_by) values(s.company_id,s.id,p_type,p_category,p_direction,p_amount,trim(coalesce(p_note,'')),auth.uid()) returning id into result;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.movement_recorded',jsonb_build_object('movement_id',result,'balance_type_id',p_type,'amount',p_amount::text,'direction',p_direction,'category',p_category));
  return result;
end $$;

create function public.close_device_shift(p_shift uuid,p_balances jsonb) returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; b public.device_shift_balances%rowtype; item jsonb; expected numeric(20,2); actual numeric(20,2); explanation text;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or s.cashier_id<>auth.uid() or public.app_role()<>'cashier' or s.status<>'open' or not public.app_entitled(s.company_id) then raise exception 'Cannot close shift'; end if;
  if jsonb_typeof(p_balances)<>'array' or jsonb_array_length(p_balances)<>(select count(*) from public.device_shift_balances where shift_id=s.id) then raise exception 'Enter every closing balance'; end if;
  for item in select value from jsonb_array_elements(p_balances) loop
    select * into b from public.device_shift_balances where shift_id=s.id and balance_type_id=(item->>'balance_type_id')::uuid for update;
    if not found or b.actual_closing is not null or coalesce(item->>'amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$' then raise exception 'Invalid closing balance'; end if;
    select b.opening_amount + coalesce(sum(case when direction='increase' then amount else -amount end),0) into expected from public.device_shift_movements where shift_id=s.id and balance_type_id=b.balance_type_id;
    actual := (item->>'amount')::numeric(20,2); explanation:=trim(coalesce(item->>'reason',''));
    if actual<>expected and explanation='' then raise exception 'Explain the closing difference'; end if;
    update public.device_shift_balances set expected_closing=expected,actual_closing=actual,closing_reason=explanation where id=b.id;
  end loop;
  update public.device_shifts set status='closing_review',ended_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.closing_submitted',jsonb_build_object('business_date',s.business_date,'period',s.period));
end $$;
revoke all on function public.open_device_shift(uuid,jsonb),public.review_device_shift(uuid,text),public.record_device_movement(uuid,uuid,text,text,numeric,text),public.close_device_shift(uuid,jsonb) from public;
grant execute on function public.open_device_shift(uuid,jsonb),public.review_device_shift(uuid,text),public.record_device_movement(uuid,uuid,text,text,numeric,text),public.close_device_shift(uuid,jsonb) to authenticated;

-- Restore the existing morning/night reporting workflow without deleting daily records.
drop trigger if exists daily_report_entry on public.daily_reports;
drop trigger if exists daily_balance_entry on public.balance_snapshots;
create or replace function public.submit_daily_report(p_date date, p_period text, p_notes text, p_lines jsonb) returns uuid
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
-- Closing remains disabled until device transfers are integrated into reconciliation.
revoke execute on function public.close_device_shift(uuid,jsonb) from authenticated;
