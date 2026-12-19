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
