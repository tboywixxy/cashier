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
