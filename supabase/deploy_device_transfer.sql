-- Cashier Records deployment bundle. Run once, after backing up and reviewing.
-- Transactional: on error the entire bundle rolls back.
-- The daily migration is skipped if its validation function already exists.
-- Existing finance records remain in place; new transfer responses and shifts
-- are stored separately. Confirm initial balances before allocating funds.
BEGIN;
DO $daily_check$
BEGIN
  IF to_regprocedure('public.validate_daily_entry()') IS NULL THEN
    EXECUTE $daily_sql$
-- Keep historic shift records unchanged; new records are daily.
alter table public.daily_reports drop constraint daily_reports_period_check;
alter table public.daily_reports add constraint daily_reports_period_check check (period in ('morning', 'night', 'daily'));
alter table public.balance_snapshots drop constraint balance_snapshots_period_check;
alter table public.balance_snapshots add constraint balance_snapshots_period_check check (period in ('morning', 'night', 'daily'));

create function public.validate_daily_entry() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.period <> 'daily' then raise exception 'New entries must be daily'; end if;
  if tg_table_name = 'daily_reports' then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.company_id::text || new.cashier_id::text || new.business_date::text, 0));
    if exists (select 1 from public.daily_reports where company_id = new.company_id and cashier_id = new.cashier_id and business_date = new.business_date) then raise exception 'A report already exists for this date'; end if;
  else
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.company_id::text || new.confirmer_id::text || new.business_date::text || new.kind || new.balance_type_id::text, 0));
    if exists (select 1 from public.balance_snapshots where company_id = new.company_id and confirmer_id = new.confirmer_id and business_date = new.business_date and kind = new.kind and balance_type_id = new.balance_type_id) then raise exception 'A balance already exists for this date and type'; end if;
  end if;
  return new;
end $$;
create trigger daily_report_entry before insert on public.daily_reports for each row execute function public.validate_daily_entry();
create trigger daily_balance_entry before insert on public.balance_snapshots for each row execute function public.validate_daily_entry();

create or replace function public.submit_daily_report(p_date date, p_period text, p_notes text, p_lines jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare company uuid; report uuid; item jsonb; type_id uuid; amount_value numeric(20,2);
begin
  company := public.app_company_id();
  if public.app_role() <> 'cashier' or not public.app_entitled(company) or p_period <> 'daily' or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines)=0 or jsonb_array_length(p_lines)>50 then raise exception 'Invalid report or subscription'; end if;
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
$daily_sql$;
  END IF;
END
$daily_check$;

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

-- Draft only: retain historical allocations and reports without inventing a device.
alter table public.allocations add column device_shift_id uuid references public.device_shifts(id);


create function public.validate_allocation_shift() returns trigger language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype;
begin
  if new.device_shift_id is null then raise exception 'Choose an assigned device shift'; end if;
  select * into s from public.device_shifts where id=new.device_shift_id and company_id=new.company_id for update;
  if not found or s.cashier_id<>new.cashier_id or s.business_date<>new.business_date or s.status not in ('assigned','handover_review','open') then raise exception 'Invalid allocation shift'; end if;
  return new;
end $$;
create trigger validate_allocation_shift before insert on public.allocations for each row execute function public.validate_allocation_shift();

create or replace function public.review_device_shift(p_shift uuid,p_note text) returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or public.app_role() <> 'company_admin' or not public.app_entitled(s.company_id) or s.status not in ('handover_review','closing_review') then raise exception 'Cannot review shift'; end if;
  if s.status='handover_review' and length(trim(coalesce(p_note,'')))=0 and exists(select 1 from public.device_shift_balances b where b.shift_id=s.id and (b.previous_closing is null or b.previous_closing<>b.opening_amount)) then raise exception 'Review note required for a difference'; end if;
  if s.status='handover_review' then
    update public.device_shift_balances set opening_reviewed_by=auth.uid(),opening_reviewed_at=now(),opening_review_note=trim(coalesce(p_note,'')) where shift_id=s.id;
    update public.device_shifts set status='open' where id=s.id;
  else
    update public.device_shift_balances set closing_reviewed_by=auth.uid(),closing_reviewed_at=now(),closing_review_note=trim(coalesce(p_note,'')) where shift_id=s.id;
    update public.device_shifts set status='closed' where id=s.id;
  end if;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.shift_reviewed',jsonb_build_object('stage',s.status,'note',trim(coalesce(p_note,''))));
end $$;

-- Closing is an actual count; reported amounts are not balance movements.
create or replace function public.close_device_shift(p_shift uuid,p_balances jsonb) returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; b public.device_shift_balances%rowtype; item jsonb;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or s.cashier_id<>auth.uid() or public.app_role()<>'cashier' or s.status<>'open' or not public.app_entitled(s.company_id) then raise exception 'Cannot close shift'; end if;
  if not exists(select 1 from public.device_shift_reports where shift_id=s.id) then raise exception 'Submit the shift report first'; end if;
  if jsonb_typeof(p_balances)<>'array' or jsonb_array_length(p_balances)<>(select count(*) from public.device_shift_balances where shift_id=s.id) then raise exception 'Enter every closing balance'; end if;
  for item in select value from jsonb_array_elements(p_balances) loop
    select * into b from public.device_shift_balances where shift_id=s.id and balance_type_id=(item->>'balance_type_id')::uuid for update;
    if not found or b.actual_closing is not null or coalesce(item->>'amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$' then raise exception 'Invalid closing balance'; end if;
    update public.device_shift_balances set expected_closing=null,actual_closing=(item->>'amount')::numeric(20,2) where id=b.id;
  end loop;
  update public.device_shifts set status='closing_review',ended_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.closing_submitted',jsonb_build_object('business_date',s.business_date,'period',s.period));
end $$;
grant execute on function public.close_device_shift(uuid,jsonb) to authenticated;
revoke execute on function public.record_device_movement(uuid,uuid,text,text,numeric,text) from authenticated;

create table public.device_shift_reports (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  shift_id uuid not null unique references public.device_shifts(id), submitted_by uuid not null references public.profiles(id),
  notes text not null default '', submitted_at timestamptz not null default now()
);
create table public.device_shift_report_lines (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  report_id uuid not null references public.device_shift_reports(id), label text not null check (length(trim(label)) between 1 and 80),
  amount numeric(20,2) not null check(amount>=0), unique(report_id,label)
);
alter table public.device_shift_reports enable row level security;
alter table public.device_shift_report_lines enable row level security;
create policy device_reports_read on public.device_shift_reports for select to authenticated using(company_id=public.app_company_id() and exists(select 1 from public.device_shifts where id=shift_id));
create policy device_report_lines_read on public.device_shift_report_lines for select to authenticated using(company_id=public.app_company_id() and exists(select 1 from public.device_shift_reports where id=report_id));
grant select on public.device_shift_reports,public.device_shift_report_lines to authenticated;
create trigger no_device_report_change before update or delete on public.device_shift_reports for each row execute function public.reject_financial_mutation();
create trigger no_device_report_line_change before update or delete on public.device_shift_report_lines for each row execute function public.reject_financial_mutation();
create view public.device_shift_report_lines_app with (security_invoker=true) as select id,company_id,report_id,label,amount::text as amount from public.device_shift_report_lines;
grant select on public.device_shift_report_lines_app to authenticated;

create function public.submit_device_shift_report(p_shift uuid,p_lines jsonb,p_notes text default '') returns uuid language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; report uuid; item jsonb; label_text text;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or s.cashier_id<>auth.uid() or public.app_role()<>'cashier' or s.status<>'open' or not public.app_entitled(s.company_id) then raise exception 'Cannot submit shift report'; end if;
  if jsonb_typeof(p_lines)<>'array' or jsonb_array_length(p_lines)=0 or jsonb_array_length(p_lines)>50 then raise exception 'Invalid report'; end if;
  insert into public.device_shift_reports(company_id,shift_id,submitted_by,notes) values(s.company_id,s.id,auth.uid(),coalesce(p_notes,'')) returning id into report;
  for item in select value from jsonb_array_elements(p_lines) loop
    label_text:=trim(coalesce(item->>'label',''));
    if length(label_text) not between 1 and 80 or coalesce(item->>'amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$' then raise exception 'Invalid report line'; end if;
    insert into public.device_shift_report_lines(company_id,report_id,label,amount) values(s.company_id,report,label_text,(item->>'amount')::numeric(20,2));
  end loop;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.report_submitted',jsonb_build_object('report_id',report));
  return report;
end $$;
revoke all on function public.submit_device_shift_report(uuid,jsonb,text) from public;
grant execute on function public.submit_device_shift_report(uuid,jsonb,text) to authenticated;

create function public.device_handover(p_shift uuid) returns table(balance_type_id uuid,previous_closing text) language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id();
  if not found or (s.cashier_id<>auth.uid() and public.app_role()<>'company_admin') then raise exception 'Not allowed'; end if;
  return query select b.balance_type_id,b.actual_closing::text from public.device_shifts prev join public.device_shift_balances b on b.shift_id=prev.id where prev.device_id=s.device_id and prev.company_id=s.company_id and prev.status='closed' and prev.business_date=case when s.period='morning' then s.business_date-1 else s.business_date end and prev.period=case when s.period='morning' then 'night' else 'morning' end;
end $$;
revoke all on function public.device_handover(uuid) from public;
grant execute on function public.device_handover(uuid) to authenticated;

create or replace view public.allocations_app with (security_invoker=true) as
  select id,company_id,cashier_id,balance_type_id,business_date,amount::text as amount,reference,notes,created_by,created_at,device_shift_id from public.allocations;

create function public.confirmer_available() returns table(balance_type_id uuid,received text,allocated text,available text) language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role()<>'confirmer' then raise exception 'Not allowed'; end if;
  return query select t.id,
    coalesce(r.amount,0)::text,coalesce(a.amount,0)::text,(coalesce(r.amount,0)-coalesce(a.amount,0))::text
  from public.balance_types t
  left join lateral (select sum(coalesce(c.corrected_amount,x.amount)) as amount from public.receipts x left join lateral (select corrected_amount from public.corrections where target_kind='receipt' and target_id=x.id order by created_at desc,id desc limit 1) c on true where x.company_id=company and x.created_by=auth.uid() and x.balance_type_id=t.id) r on true
  left join lateral (select sum(coalesce(c.corrected_amount,x.amount)) as amount from public.allocations x left join lateral (select corrected_amount from public.corrections where target_kind='allocation' and target_id=x.id order by created_at desc,id desc limit 1) c on true where x.company_id=company and x.created_by=auth.uid() and x.balance_type_id=t.id) a on true
  where t.company_id=company;
end $$;
revoke all on function public.confirmer_available() from public;
grant execute on function public.confirmer_available() to authenticated;

create table public.device_report_corrections (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  line_id uuid not null references public.device_shift_report_lines(id), previous_amount numeric(20,2) not null,
  corrected_amount numeric(20,2) not null check(corrected_amount>=0), reason text not null check(length(trim(reason))>0),
  author_id uuid not null references public.profiles(id), created_at timestamptz not null default now()
);
alter table public.device_report_corrections enable row level security;
create policy device_report_corrections_read on public.device_report_corrections for select to authenticated using(company_id=public.app_company_id() and exists(select 1 from public.device_shift_report_lines where id=line_id));
grant select on public.device_report_corrections to authenticated;
create trigger no_device_report_correction_change before update or delete on public.device_report_corrections for each row execute function public.reject_financial_mutation();
create view public.device_report_corrections_app with (security_invoker=true) as select id,company_id,line_id,previous_amount::text,corrected_amount::text,reason,author_id,created_at from public.device_report_corrections;
grant select on public.device_report_corrections_app to authenticated;
create function public.correct_device_report_line(p_line uuid,p_amount numeric,p_reason text) returns void language plpgsql security definer set search_path='' as $$
declare line public.device_shift_report_lines%rowtype; report public.device_shift_reports%rowtype; shift public.device_shifts%rowtype; old_amount numeric(20,2);
begin
  if public.app_role()<>'company_admin' then raise exception 'Not allowed'; end if;
  select * into line from public.device_shift_report_lines where id=p_line and company_id=public.app_company_id() for update;
  if not found or p_amount is null or p_amount<0 or p_amount<>round(p_amount,2) or length(trim(coalesce(p_reason,'')))=0 or not public.app_entitled(line.company_id) then raise exception 'Invalid correction'; end if;
  select * into report from public.device_shift_reports where id=line.report_id;
  select * into shift from public.device_shifts where id=report.shift_id;
  select coalesce((select corrected_amount from public.device_report_corrections where line_id=line.id order by created_at desc,id desc limit 1),line.amount) into old_amount;
  if old_amount=p_amount then raise exception 'Correction must change the amount'; end if;
  insert into public.device_report_corrections(company_id,line_id,previous_amount,corrected_amount,reason,author_id) values(line.company_id,line.id,old_amount,p_amount,trim(p_reason),auth.uid());
  perform public.device_audit(line.company_id,shift.id,shift.cashier_id,'device.report_corrected',jsonb_build_object('line_id',line.id,'label',line.label,'before',old_amount::text,'after',p_amount::text,'reason',trim(p_reason)));
end $$;
revoke all on function public.correct_device_report_line(uuid,numeric,text) from public;
grant execute on function public.correct_device_report_line(uuid,numeric,text) to authenticated;
-- Device activity is visible only to the actor, affected cashier, or company admin.
drop policy audit_read on public.audit_events;
create policy audit_read on public.audit_events for select to authenticated using (
 (company_id=public.app_company_id() and (public.app_role()='company_admin' or (public.app_role() in ('cashier','confirmer') and (actor_id=auth.uid() or affected_actor_id=auth.uid()) and action in ('funding.created','receipt.created','allocation.created','allocation.acknowledged','report.submitted','report.line.recorded','balance.opening.recorded','balance.closing.recorded','record.corrected','device.shift_assigned','device.shift_reassigned','device.opening_submitted','device.shift_reviewed','device.closing_submitted','device.report_submitted','device.report_corrected'))))
 or (company_id is null and public.app_role()='platform_admin')
);

create function public.reassign_device_shift(p_shift uuid,p_cashier uuid) returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; previous_cashier uuid;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or public.app_role()<>'company_admin' or s.status<>'assigned' or not public.app_entitled(s.company_id) then raise exception 'Cannot change this assignment'; end if;
  if exists(select 1 from public.allocations where device_shift_id=s.id) then raise exception 'Cannot reassign a shift with allocations'; end if;
  if not exists(select 1 from public.profiles where id=p_cashier and company_id=s.company_id and role='cashier' and active) then raise exception 'Invalid cashier'; end if;
  previous_cashier := s.cashier_id;
  update public.device_shifts set cashier_id=p_cashier,assigned_by=auth.uid(),assigned_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,p_cashier,'device.shift_reassigned',jsonb_build_object('previous_cashier_id',previous_cashier,'business_date',s.business_date,'period',s.period));
end $$;
revoke all on function public.reassign_device_shift(uuid,uuid) from public;
grant execute on function public.reassign_device_shift(uuid,uuid) to authenticated;

-- Draft: no live data is changed or inferred. Existing transfers remain the
-- financial record; the tables below store responses and reviews only.
create table public.confirmer_initial_balances (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  confirmer_id uuid not null references public.profiles(id), balance_type_id uuid not null,
  amount numeric(20,2) not null check(amount>=0), created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(), unique(company_id,confirmer_id,balance_type_id),
  foreign key(company_id,balance_type_id) references public.balance_types(company_id,id)
);
create table public.transfer_responses (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  funding_id uuid references public.fundings(id), allocation_id uuid references public.allocations(id),
  status text not null check(status in ('confirmed','disputed')), reason text not null default '',
  actor_id uuid not null references public.profiles(id), created_at timestamptz not null default now(),
  check ((funding_id is null) <> (allocation_id is null)), check(status<>'disputed' or length(trim(reason))>0)
);
create table public.transfer_problem_reviews (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  response_id uuid not null unique references public.transfer_responses(id), note text not null check(length(trim(note))>0),
  reviewed_by uuid not null references public.profiles(id), created_at timestamptz not null default now()
);
create index transfer_responses_funding_idx on public.transfer_responses(funding_id,created_at desc,id desc);
create index transfer_responses_allocation_idx on public.transfer_responses(allocation_id,created_at desc,id desc);
create trigger no_initial_change before update or delete on public.confirmer_initial_balances for each row execute function public.reject_financial_mutation();
create trigger no_transfer_response_change before update or delete on public.transfer_responses for each row execute function public.reject_financial_mutation();
create trigger no_transfer_review_change before update or delete on public.transfer_problem_reviews for each row execute function public.reject_financial_mutation();
alter table public.confirmer_initial_balances enable row level security;
alter table public.transfer_responses enable row level security;
alter table public.transfer_problem_reviews enable row level security;
create policy initial_balances_read on public.confirmer_initial_balances for select to authenticated using(company_id=public.app_company_id() and (public.app_role()='company_admin' or confirmer_id=auth.uid()));
create policy transfer_responses_read on public.transfer_responses for select to authenticated using(company_id=public.app_company_id() and ((funding_id is not null and exists(select 1 from public.fundings where id=funding_id)) or (allocation_id is not null and exists(select 1 from public.allocations where id=allocation_id))));
create policy transfer_reviews_read on public.transfer_problem_reviews for select to authenticated using(company_id=public.app_company_id() and exists(select 1 from public.transfer_responses where id=response_id));
grant select on public.confirmer_initial_balances,public.transfer_responses,public.transfer_problem_reviews to authenticated;
create view public.confirmer_initial_balances_app with (security_invoker=true) as select id,company_id,confirmer_id,balance_type_id,amount::text,created_by,created_at from public.confirmer_initial_balances;
grant select on public.confirmer_initial_balances_app to authenticated;

create table public.confirmer_initial_corrections (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  initial_id uuid not null references public.confirmer_initial_balances(id), previous_amount numeric(20,2) not null,
  corrected_amount numeric(20,2) not null check(corrected_amount>=0), reason text not null check(length(trim(reason))>0),
  author_id uuid not null references public.profiles(id), created_at timestamptz not null default now()
);
alter table public.confirmer_initial_corrections enable row level security;
create policy initial_corrections_read on public.confirmer_initial_corrections for select to authenticated using(company_id=public.app_company_id() and exists(select 1 from public.confirmer_initial_balances where id=initial_id));
grant select on public.confirmer_initial_corrections to authenticated;
create trigger no_initial_correction_change before update or delete on public.confirmer_initial_corrections for each row execute function public.reject_financial_mutation();
create view public.confirmer_initial_corrections_app with (security_invoker=true) as select id,company_id,initial_id,previous_amount::text,corrected_amount::text,reason,author_id,created_at from public.confirmer_initial_corrections;
grant select on public.confirmer_initial_corrections_app to authenticated;

create function public.set_confirmer_initial_balance(p_type uuid,p_amount numeric) returns void language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role()<>'confirmer' or not public.app_entitled(company) or p_amount is null or p_amount<0 or p_amount<>round(p_amount,2) or not exists(select 1 from public.balance_types where id=p_type and company_id=company and active) then raise exception 'Invalid initial balance'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || auth.uid()::text || p_type::text,2));
  insert into public.confirmer_initial_balances(company_id,confirmer_id,balance_type_id,amount,created_by) values(company,auth.uid(),p_type,p_amount,auth.uid());
  perform public.device_audit(company,null,auth.uid(),'transfer.initial_balance_set',jsonb_build_object('balance_type_id',p_type,'amount',p_amount::text));
end $$;
revoke all on function public.set_confirmer_initial_balance(uuid,numeric) from public;
grant execute on function public.set_confirmer_initial_balance(uuid,numeric) to authenticated;

create function public.transfer_answer(p_kind text,p_id uuid,p_amount numeric,p_status text,p_reason text default '') returns void language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id(); receiver uuid; sent numeric(20,2); last_response public.transfer_responses%rowtype; affected uuid;
begin
  if p_status not in ('confirmed','disputed') or (p_status='disputed' and length(trim(coalesce(p_reason,'')))=0) or not public.app_entitled(company) then raise exception 'Invalid transfer response'; end if;
  if p_kind='funding' then
    select f.confirmer_id,coalesce((select corrected_amount from public.corrections where target_kind='funding' and target_id=f.id order by created_at desc,id desc limit 1),f.amount) into receiver,sent from public.fundings f where f.id=p_id and f.company_id=company for update;
    if not found or public.app_role()<>'confirmer' or receiver<>auth.uid() then raise exception 'Not allowed'; end if;
    if exists(select 1 from public.receipts where funding_id=p_id) then raise exception 'Transfer already answered'; end if;
    select * into last_response from public.transfer_responses where funding_id=p_id order by created_at desc,id desc limit 1;
  elsif p_kind='allocation' then
    select a.cashier_id,coalesce((select corrected_amount from public.corrections where target_kind='allocation' and target_id=a.id order by created_at desc,id desc limit 1),a.amount) into receiver,sent from public.allocations a where a.id=p_id and a.company_id=company for update;
    if not found or public.app_role()<>'cashier' or receiver<>auth.uid() then raise exception 'Not allowed'; end if;
    if exists(select 1 from public.acknowledgements where allocation_id=p_id) then raise exception 'Transfer already answered'; end if;
    select * into last_response from public.transfer_responses where allocation_id=p_id order by created_at desc,id desc limit 1;
  else raise exception 'Invalid transfer'; end if;
  if sent<>p_amount or p_amount is null then raise exception 'Transfer amount changed; refresh before responding'; end if;
  if last_response.id is not null and (last_response.status='confirmed' or not exists(select 1 from public.transfer_problem_reviews where response_id=last_response.id)) then raise exception 'Transfer already answered'; end if;
  insert into public.transfer_responses(company_id,funding_id,allocation_id,status,reason,actor_id) values(company,case when p_kind='funding' then p_id end,case when p_kind='allocation' then p_id end,p_status,trim(coalesce(p_reason,'')),auth.uid());
  select case when p_kind='funding' then (select created_by from public.fundings where id=p_id) else (select created_by from public.allocations where id=p_id) end into affected;
  perform public.device_audit(company,p_id,affected,'transfer.'||p_status,jsonb_build_object('kind',p_kind,'reason',trim(coalesce(p_reason,''))));
end $$;
revoke all on function public.transfer_answer(text,uuid,numeric,text,text) from public;
grant execute on function public.transfer_answer(text,uuid,numeric,text,text) to authenticated;

create function public.review_transfer_problem(p_response uuid,p_note text) returns void language plpgsql security definer set search_path='' as $$
declare r public.transfer_responses%rowtype; company uuid := public.app_company_id();
begin
  select * into r from public.transfer_responses where id=p_response and company_id=company for update;
  if not found or public.app_role()<>'company_admin' or r.status<>'disputed' or length(trim(coalesce(p_note,'')))=0 or not public.app_entitled(company) then raise exception 'Invalid problem review'; end if;
  insert into public.transfer_problem_reviews(company_id,response_id,note,reviewed_by) values(company,r.id,trim(p_note),auth.uid());
  perform public.device_audit(company,coalesce(r.funding_id,r.allocation_id),r.actor_id,'transfer.problem_reviewed',jsonb_build_object('note',trim(p_note)));
end $$;
revoke all on function public.review_transfer_problem(uuid,text) from public;
grant execute on function public.review_transfer_problem(uuid,text) to authenticated;

-- New confirmations never write another amount-bearing receipt or acknowledgement.
revoke insert on public.receipts,public.acknowledgements from authenticated;

drop function public.confirmer_available();
create function public.confirmer_available() returns table(balance_type_id uuid,initial text,received text,allocated text,available text) language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role()<>'confirmer' then raise exception 'Not allowed'; end if;
  return query select t.id,coalesce(ic.corrected_amount,i.amount)::text,coalesce(r.amount,0)::text,coalesce(a.amount,0)::text,
    case when i.amount is null then null else (coalesce(ic.corrected_amount,i.amount)+coalesce(r.amount,0)-coalesce(a.amount,0))::text end
  from public.balance_types t
  left join public.confirmer_initial_balances i on i.company_id=company and i.confirmer_id=auth.uid() and i.balance_type_id=t.id
  left join lateral (select corrected_amount from public.confirmer_initial_corrections where initial_id=i.id order by created_at desc,id desc limit 1) ic on true
  left join lateral (
    select coalesce((select sum(coalesce(c.corrected_amount,x.amount)) from public.receipts x left join lateral (select corrected_amount from public.corrections where target_kind='receipt' and target_id=x.id order by created_at desc,id desc limit 1) c on true where x.company_id=company and x.created_by=auth.uid() and x.balance_type_id=t.id),0)
      + coalesce((select sum(coalesce(c.corrected_amount,f.amount)) from public.fundings f left join lateral (select corrected_amount from public.corrections where target_kind='funding' and target_id=f.id order by created_at desc,id desc limit 1) c on true where f.company_id=company and f.confirmer_id=auth.uid() and f.balance_type_id=t.id and not exists(select 1 from public.receipts where funding_id=f.id) and (select status from public.transfer_responses where funding_id=f.id order by created_at desc,id desc limit 1)='confirmed'),0) as amount
  ) r on true
  left join lateral (select sum(coalesce(c.corrected_amount,x.amount)) as amount from public.allocations x left join lateral (select corrected_amount from public.corrections where target_kind='allocation' and target_id=x.id order by created_at desc,id desc limit 1) c on true where x.company_id=company and x.created_by=auth.uid() and x.balance_type_id=t.id) a on true
  where t.company_id=company;
end $$;
revoke all on function public.confirmer_available() from public;
grant execute on function public.confirmer_available() to authenticated;

create function public.reserve_confirmer_allocation() returns trigger language plpgsql security definer set search_path='' as $$
declare remaining numeric; baseline text;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.company_id::text || new.created_by::text || new.balance_type_id::text,2));
  select initial,available::numeric into baseline,remaining from public.confirmer_available() where balance_type_id=new.balance_type_id;
  if baseline is null then raise exception 'Set the initial balance first'; end if;
  if remaining < new.amount then raise exception 'Insufficient available balance'; end if;
  return new;
end $$;
create trigger reserve_confirmer_allocation before insert on public.allocations for each row execute function public.reserve_confirmer_allocation();

-- Guard corrections so confirmed amounts do not change underneath a receiver.
-- Unresolved disputes may be corrected by an admin before requesting a new confirmation.
create function public.guard_transfer_correction() returns trigger language plpgsql security definer set search_path='' as $$
declare response public.transfer_responses%rowtype; owner_id uuid; company uuid; type_id uuid; prior numeric; remaining numeric; initial_amount text;
begin
  if new.target_kind not in ('funding','allocation','receipt') then return new; end if;
  if new.target_kind in ('funding','allocation') and new.corrected_amount <= 0 then raise exception 'Transfer amount must remain positive'; end if;
  if new.target_kind='receipt' then
    select company_id,created_by,balance_type_id,amount into company,owner_id,type_id,prior from public.receipts where id=new.target_id for update;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || owner_id::text || type_id::text,2));
    select coalesce((select corrected_amount from public.corrections where target_kind='receipt' and target_id=new.target_id order by created_at desc,id desc limit 1),prior) into prior;
    if new.corrected_amount<prior and (public.confirmer_balance_for(company,owner_id,type_id) is null or public.confirmer_balance_for(company,owner_id,type_id)<prior-new.corrected_amount) then raise exception 'Insufficient available balance for correction'; end if;
    return new;
  end if;
  if new.target_kind='funding' then
    select company_id,confirmer_id,balance_type_id,amount into company,owner_id,type_id,prior from public.fundings where id=new.target_id for update;
    select * into response from public.transfer_responses where funding_id=new.target_id order by created_at desc,id desc limit 1;
    if exists(select 1 from public.receipts where funding_id=new.target_id) then raise exception 'Confirmed transfers cannot be changed'; end if;
  else
    select company_id,created_by,balance_type_id,amount into company,owner_id,type_id,prior from public.allocations where id=new.target_id for update;
    select * into response from public.transfer_responses where allocation_id=new.target_id order by created_at desc,id desc limit 1;
    if exists(select 1 from public.acknowledgements where allocation_id=new.target_id) then raise exception 'Confirmed transfers cannot be changed'; end if;
  end if;
  if response.id is not null and (response.status='confirmed' or exists(select 1 from public.transfer_problem_reviews where response_id=response.id) or public.app_role()<>'company_admin') then raise exception 'Confirmed or reviewed transfers cannot be changed'; end if;
  if new.target_kind='allocation' then
    -- Existing reservation cannot be increased past the remaining balance.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || owner_id::text || type_id::text,2));
    select coalesce((select corrected_amount from public.corrections where target_kind='allocation' and target_id=new.target_id order by created_at desc,id desc limit 1),prior) into prior;
    if new.corrected_amount>prior then
      remaining := public.confirmer_balance_for(company,owner_id,type_id);
      if remaining is null or remaining<new.corrected_amount-prior then raise exception 'Insufficient available balance for correction'; end if;
    end if;
  end if;
  return new;
end $$;
create trigger a_guard_transfer_correction before insert on public.corrections for each row execute function public.guard_transfer_correction();

create function public.my_allocation_senders() returns table(allocation_id uuid,sender_name text) language plpgsql security definer set search_path='' as $$
begin
  if public.app_role()<>'cashier' then raise exception 'Not allowed'; end if;
  return query select a.id,p.full_name from public.allocations a join public.profiles p on p.id=a.created_by where a.company_id=public.app_company_id() and a.cashier_id=auth.uid();
end $$;
revoke all on function public.my_allocation_senders() from public;
grant execute on function public.my_allocation_senders() to authenticated;

-- Internal balance calculation for validating admin corrections against reservations.
create function public.confirmer_balance_for(p_company uuid,p_confirmer uuid,p_type uuid) returns numeric language sql stable security definer set search_path='' as $$
  select coalesce((select corrected_amount from public.confirmer_initial_corrections where initial_id=i.id order by created_at desc,id desc limit 1),i.amount)
  + coalesce((select sum(coalesce(c.corrected_amount,r.amount)) from public.receipts r left join lateral (select corrected_amount from public.corrections where target_kind='receipt' and target_id=r.id order by created_at desc,id desc limit 1) c on true where r.company_id=p_company and r.created_by=p_confirmer and r.balance_type_id=p_type),0)
  + coalesce((select sum(coalesce(c.corrected_amount,f.amount)) from public.fundings f left join lateral (select corrected_amount from public.corrections where target_kind='funding' and target_id=f.id order by created_at desc,id desc limit 1) c on true where f.company_id=p_company and f.confirmer_id=p_confirmer and f.balance_type_id=p_type and not exists(select 1 from public.receipts where funding_id=f.id) and (select status from public.transfer_responses where funding_id=f.id order by created_at desc,id desc limit 1)='confirmed'),0)
  - coalesce((select sum(coalesce(c.corrected_amount,a.amount)) from public.allocations a left join lateral (select corrected_amount from public.corrections where target_kind='allocation' and target_id=a.id order by created_at desc,id desc limit 1) c on true where a.company_id=p_company and a.created_by=p_confirmer and a.balance_type_id=p_type),0)
  from public.confirmer_initial_balances i where i.company_id=p_company and i.confirmer_id=p_confirmer and i.balance_type_id=p_type
$$;
revoke all on function public.confirmer_balance_for(uuid,uuid,uuid) from public;

-- Sent time is interpreted in the company time zone; created_at remains the audit time.
alter table public.fundings add column sent_local timestamp without time zone, add column sent_at timestamptz;
alter table public.allocations add column sent_local timestamp without time zone, add column sent_at timestamptz;
create function public.set_transfer_sent_time() returns trigger language plpgsql security definer set search_path='' as $$
declare tz text;
begin
  if new.sent_local is not null then
    select timezone into tz from public.companies where id=new.company_id;
    new.sent_at := new.sent_local at time zone tz;
  else new.sent_at := now(); end if;
  return new;
end $$;
create trigger transfer_funding_sent_time before insert on public.fundings for each row execute function public.set_transfer_sent_time();
create trigger transfer_allocation_sent_time before insert on public.allocations for each row execute function public.set_transfer_sent_time();
create or replace view public.fundings_app with (security_invoker=true) as select id,company_id,confirmer_id,balance_type_id,business_date,amount::text as amount,reference,notes,created_by,created_at,sent_local,sent_at from public.fundings;
create or replace view public.allocations_app with (security_invoker=true) as select id,company_id,cashier_id,balance_type_id,business_date,amount::text as amount,reference,notes,created_by,created_at,device_shift_id,sent_local,sent_at from public.allocations;

-- Permit each participant to see their own transfer activity and the admin to see all company activity.
drop policy audit_read on public.audit_events;
create policy audit_read on public.audit_events for select to authenticated using (
 (company_id=public.app_company_id() and (public.app_role()='company_admin' or (public.app_role() in ('cashier','confirmer') and (actor_id=auth.uid() or affected_actor_id=auth.uid()) and action in ('funding.created','receipt.created','allocation.created','allocation.acknowledged','report.submitted','report.line.recorded','balance.opening.recorded','balance.closing.recorded','record.corrected','device.shift_assigned','device.shift_reassigned','device.opening_submitted','device.shift_reviewed','device.closing_submitted','device.report_submitted','device.report_corrected','transfer.initial_balance_set','transfer.initial_balance_corrected','transfer.confirmed','transfer.disputed','transfer.problem_reviewed'))))
 or (company_id is null and public.app_role()='platform_admin')
);

create function public.open_transfer_problems() returns table(business_date date) language plpgsql security definer set search_path='' as $$
begin
  if public.app_role()<>'company_admin' then raise exception 'Not allowed'; end if;
  return query select coalesce(f.business_date,a.business_date) from public.transfer_responses r
  left join public.fundings f on f.id=r.funding_id
  left join public.allocations a on a.id=r.allocation_id
  where r.company_id=public.app_company_id() and r.status='disputed' and not exists(select 1 from public.transfer_problem_reviews where response_id=r.id)
  order by r.created_at desc limit 1;
end $$;
revoke all on function public.open_transfer_problems() from public;
grant execute on function public.open_transfer_problems() to authenticated;

create function public.correct_confirmer_initial(p_initial uuid,p_amount numeric,p_reason text) returns void language plpgsql security definer set search_path='' as $$
declare initial_record public.confirmer_initial_balances%rowtype; previous numeric; remaining numeric;
begin
  select * into initial_record from public.confirmer_initial_balances where id=p_initial and company_id=public.app_company_id() for update;
  if not found or public.app_role()<>'company_admin' or not public.app_entitled(initial_record.company_id) or p_amount is null or p_amount<0 or p_amount<>round(p_amount,2) or length(trim(coalesce(p_reason,'')))=0 then raise exception 'Invalid correction'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(initial_record.company_id::text || initial_record.confirmer_id::text || initial_record.balance_type_id::text,2));
  select coalesce((select corrected_amount from public.confirmer_initial_corrections where initial_id=initial_record.id order by created_at desc,id desc limit 1),initial_record.amount) into previous;
  if previous=p_amount then raise exception 'Correction must change the amount'; end if;
  remaining := public.confirmer_balance_for(initial_record.company_id,initial_record.confirmer_id,initial_record.balance_type_id);
  if p_amount<previous and remaining<previous-p_amount then raise exception 'Insufficient available balance for correction'; end if;
  insert into public.confirmer_initial_corrections(company_id,initial_id,previous_amount,corrected_amount,reason,author_id) values(initial_record.company_id,initial_record.id,previous,p_amount,trim(p_reason),auth.uid());
  perform public.device_audit(initial_record.company_id,initial_record.id,initial_record.confirmer_id,'transfer.initial_balance_corrected',jsonb_build_object('before',previous::text,'after',p_amount::text,'reason',trim(p_reason)));
end $$;
revoke all on function public.correct_confirmer_initial(uuid,numeric,text) from public;
grant execute on function public.correct_confirmer_initial(uuid,numeric,text) to authenticated;

-- Reported amounts cannot exceed the cashier's effective allocations.
create function public.cashier_allocated_amount(p_company uuid,p_cashier uuid,p_type uuid,p_date date,p_shift uuid)
returns numeric language sql stable security definer set search_path='' as $$
  select coalesce(sum(coalesce(c.corrected_amount,a.amount)),0)
  from public.allocations a
  left join lateral (
    select corrected_amount from public.corrections
    where target_kind='allocation' and target_id=a.id
    order by created_at desc,id desc limit 1
  ) c on true
  where a.company_id=p_company and a.cashier_id=p_cashier
    and (p_type is null or a.balance_type_id=p_type)
    and (p_date is null or a.business_date<=p_date)
    and (p_shift is null or a.device_shift_id=p_shift)
$$;
revoke all on function public.cashier_allocated_amount(uuid,uuid,uuid,date,uuid) from public;

create function public.cashier_report_limits(p_date date) returns table(balance_type_id uuid,allocated text)
language plpgsql stable security definer set search_path='' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role()<>'cashier' then raise exception 'Not allowed'; end if;
  return query select t.id,public.cashier_allocated_amount(company,auth.uid(),t.id,p_date,null)::text
  from public.balance_types t where t.company_id=company and t.active;
end $$;

create function public.guard_cashier_report_correction() returns trigger language plpgsql security definer set search_path='' as $$
declare report_company uuid; report_cashier uuid; report_type uuid; report_date date;
begin
  if new.target_kind<>'report_line' or public.app_role()<>'cashier' then return new; end if;
  select l.company_id,r.cashier_id,l.balance_type_id,r.business_date into report_company,report_cashier,report_type,report_date
  from public.report_lines l join public.daily_reports r on r.id=l.report_id where l.id=new.target_id;
  if report_cashier=auth.uid() and new.corrected_amount>public.cashier_allocated_amount(report_company,report_cashier,report_type,report_date,null) then
    raise exception 'Report amount exceeds allocated balance';
  end if;
  return new;
end $$;
create trigger b_guard_cashier_report_correction before insert on public.corrections for each row execute function public.guard_cashier_report_correction();
revoke all on function public.cashier_report_limits(date) from public;
grant execute on function public.cashier_report_limits(date) to authenticated;

create or replace function public.submit_daily_report(p_date date,p_period text,p_notes text,p_lines jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare company uuid; report uuid; item jsonb; type_id uuid; amount_value numeric(20,2);
begin
  company := public.app_company_id();
  if public.app_role()<>'cashier' or not public.app_entitled(company) or p_period not in ('morning','night') or jsonb_typeof(p_lines)<>'array' or jsonb_array_length(p_lines)=0 or jsonb_array_length(p_lines)>50 then raise exception 'Invalid report or subscription'; end if;
  insert into public.daily_reports(company_id,cashier_id,business_date,period,notes) values(company,auth.uid(),p_date,p_period,coalesce(p_notes,'')) returning id into report;
  for item in select value from jsonb_array_elements(p_lines) loop
    type_id := (item->>'balance_type_id')::uuid;
    if coalesce(item->>'amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$' then raise exception 'Invalid amount precision'; end if;
    amount_value := (item->>'amount')::numeric(20,2);
    if not exists(select 1 from public.balance_types where id=type_id and company_id=company and active) then raise exception 'Invalid report line'; end if;
    if amount_value>public.cashier_allocated_amount(company,auth.uid(),type_id,p_date,null) then raise exception 'Report amount exceeds allocated balance'; end if;
    insert into public.report_lines(company_id,report_id,balance_type_id,amount) values(company,report,type_id,amount_value);
  end loop;
  return report;
end $$;

create or replace function public.submit_device_shift_report(p_shift uuid,p_lines jsonb,p_notes text default '') returns uuid
language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; report uuid; item jsonb; label_text text; reported numeric := 0;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or s.cashier_id<>auth.uid() or public.app_role()<>'cashier' or s.status<>'open' or not public.app_entitled(s.company_id) then raise exception 'Cannot submit shift report'; end if;
  if jsonb_typeof(p_lines)<>'array' or jsonb_array_length(p_lines)=0 or jsonb_array_length(p_lines)>50 then raise exception 'Invalid report'; end if;
  insert into public.device_shift_reports(company_id,shift_id,submitted_by,notes) values(s.company_id,s.id,auth.uid(),coalesce(p_notes,'')) returning id into report;
  for item in select value from jsonb_array_elements(p_lines) loop
    label_text := trim(coalesce(item->>'label',''));
    if length(label_text) not between 1 and 80 or coalesce(item->>'amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$' then raise exception 'Invalid report line'; end if;
    reported := reported+(item->>'amount')::numeric(20,2);
    insert into public.device_shift_report_lines(company_id,report_id,label,amount) values(s.company_id,report,label_text,(item->>'amount')::numeric(20,2));
  end loop;
  if reported>public.cashier_allocated_amount(s.company_id,auth.uid(),null,null,s.id) then raise exception 'Report amount exceeds allocated balance'; end if;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.report_submitted',jsonb_build_object('report_id',report));
  return report;
end $$;

-- Keep a handover chain for each device, even when a scheduled shift is skipped.
alter table public.device_shifts
  add column previous_shift_id uuid references public.device_shifts(id),
  add column sequence_reason text not null default '';
create unique index device_shift_one_successor on public.device_shifts(previous_shift_id) where previous_shift_id is not null;

-- Link existing shifts in their recorded order. Historical gaps remain unexplained.
with ordered as (
  select id, lag(id) over (partition by company_id, device_id order by business_date, case period when 'morning' then 0 else 1 end) as predecessor
  from public.device_shifts
)
update public.device_shifts s set previous_shift_id=ordered.predecessor
from ordered where ordered.id=s.id and ordered.predecessor is not null;

drop function public.assign_device_shift(uuid,uuid,date,text);
create function public.assign_device_shift(p_device uuid,p_cashier uuid,p_date date,p_period text,p_reason text) returns uuid
language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id(); result uuid; previous public.device_shifts%rowtype; expected_date date; expected_period text; reason_text text := trim(coalesce(p_reason,''));
begin
  if public.app_role()<>'company_admin' or not public.app_entitled(company) then raise exception 'Not allowed'; end if;
  if p_date is null or p_period not in ('morning','night') or not exists(select 1 from public.devices where id=p_device and company_id=company and active) or not exists(select 1 from public.profiles where id=p_cashier and company_id=company and role='cashier' and active) then raise exception 'Invalid shift assignment'; end if;
  if length(reason_text)>500 then raise exception 'Shift sequence reason is too long'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_device::text,1));
  select * into previous from public.device_shifts where company_id=company and device_id=p_device
    order by business_date desc,case period when 'night' then 1 else 0 end desc limit 1;
  if previous.id is not null then
    if p_date<previous.business_date or (p_date=previous.business_date and (previous.period='night' or p_period='morning')) then
      raise exception 'Assign this device shifts in chronological order';
    end if;
    expected_date := case when previous.period='morning' then previous.business_date else previous.business_date+1 end;
    expected_period := case when previous.period='morning' then 'night' else 'morning' end;
    if (p_date<>expected_date or p_period<>expected_period) and reason_text='' then
      raise exception 'Explain why the expected % shift on % was skipped',expected_period,expected_date;
    end if;
  end if;
  insert into public.device_shifts(company_id,device_id,cashier_id,business_date,period,assigned_by,previous_shift_id,sequence_reason)
  values(company,p_device,p_cashier,p_date,p_period,auth.uid(),previous.id,reason_text) returning id into result;
  perform public.device_audit(company,result,p_cashier,'device.shift_assigned',jsonb_build_object('business_date',p_date,'period',p_period,'device_id',p_device,'previous_shift_id',previous.id,'sequence_reason',reason_text));
  return result;
end $$;
revoke all on function public.assign_device_shift(uuid,uuid,date,text,text) from public;
grant execute on function public.assign_device_shift(uuid,uuid,date,text,text) to authenticated;

create or replace function public.device_handover(p_shift uuid) returns table(balance_type_id uuid,previous_closing text)
language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; prior_status text;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id();
  if not found or (s.cashier_id<>auth.uid() and public.app_role()<>'company_admin') then raise exception 'Not allowed'; end if;
  if s.previous_shift_id is not null then
    select status into prior_status from public.device_shifts where id=s.previous_shift_id;
    if prior_status is distinct from 'closed' then raise exception 'Previous shift must be reviewed and closed'; end if;
  end if;
  return query select b.balance_type_id,b.actual_closing::text
    from public.device_shift_balances b where b.shift_id=s.previous_shift_id;
end $$;

create or replace function public.open_device_shift(p_shift uuid,p_balances jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; prior public.device_shifts%rowtype; item jsonb; t uuid; entered numeric(20,2); previous numeric(20,2); explanation text; expected_count int;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or s.cashier_id<>auth.uid() or public.app_role()<>'cashier' or s.status<>'assigned' or not public.app_entitled(s.company_id) then raise exception 'Cannot open shift'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(s.device_id::text,1));
  if s.previous_shift_id is not null then
    select * into prior from public.device_shifts where id=s.previous_shift_id and company_id=s.company_id and device_id=s.device_id for update;
    if not found or prior.status<>'closed' then raise exception 'Previous shift must be reviewed and closed'; end if;
  end if;
  if exists(select 1 from public.device_shifts where device_id=s.device_id and id<>s.id and status in ('handover_review','open','closing_review')) then raise exception 'Another shift is active'; end if;
  if jsonb_typeof(p_balances)<>'array' then raise exception 'Enter opening balances'; end if;
  select count(*) into expected_count from public.balance_types where company_id=s.company_id and active;
  if expected_count=0 or jsonb_array_length(p_balances)<>expected_count then raise exception 'Enter every opening balance'; end if;
  for item in select value from jsonb_array_elements(p_balances) loop
    t := (item->>'balance_type_id')::uuid;
    if not exists(select 1 from public.balance_types where id=t and company_id=s.company_id and active) or coalesce(item->>'amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$' then raise exception 'Invalid opening balance'; end if;
    entered := (item->>'amount')::numeric(20,2); explanation := trim(coalesce(item->>'reason',''));
    previous := null;
    if prior.id is not null then select actual_closing into previous from public.device_shift_balances where shift_id=prior.id and balance_type_id=t; end if;
    if (previous is null or previous<>entered) and explanation='' then raise exception 'Explain missing or different handover'; end if;
    insert into public.device_shift_balances(company_id,shift_id,balance_type_id,previous_closing,opening_amount,opening_reason)
    values(s.company_id,s.id,t,previous,entered,explanation);
  end loop;
  update public.device_shifts set status=case when exists(select 1 from public.device_shift_balances where shift_id=s.id and (previous_closing is null or previous_closing<>opening_amount)) then 'handover_review' else 'open' end,started_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.opening_submitted',jsonb_build_object('business_date',s.business_date,'period',s.period,'previous_shift_id',s.previous_shift_id));
end $$;

COMMIT;
