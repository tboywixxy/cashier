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
