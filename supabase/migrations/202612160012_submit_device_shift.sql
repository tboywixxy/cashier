-- Finish a device shift with one report and one closing amount per opening type.
-- Older report lines remain readable even when they were entered with free-text labels.
begin;

alter table public.device_shift_report_lines
  add column balance_type_id uuid,
  add constraint device_shift_report_line_type_company
    foreign key (company_id,balance_type_id) references public.balance_types(company_id,id);
create unique index device_shift_report_one_line_per_type
  on public.device_shift_report_lines(report_id,balance_type_id)
  where balance_type_id is not null;

create function public.submit_device_shift(p_shift uuid,p_lines jsonb,p_notes text default '') returns uuid
language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; b public.device_shift_balances%rowtype;
  item jsonb; type_id uuid; type_name text; report_id uuid; expected_count int;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or s.cashier_id<>auth.uid() or public.app_role()<>'cashier'
    or s.status<>'open' or not public.app_entitled(s.company_id)
  then raise exception 'This device shift is not open for submission'; end if;
  if exists(select 1 from public.device_shift_reports where shift_id=s.id)
  then raise exception 'This shift already has a report; submit its closing balances'; end if;
  select count(*) into expected_count from public.device_shift_balances where shift_id=s.id;
  if jsonb_typeof(p_lines)<>'array' or expected_count=0 or jsonb_array_length(p_lines)<>expected_count
  then raise exception 'Enter a reported amount and closing balance for every balance type'; end if;

  insert into public.device_shift_reports(company_id,shift_id,submitted_by,notes)
    values(s.company_id,s.id,auth.uid(),coalesce(p_notes,'')) returning id into report_id;
  for item in select value from jsonb_array_elements(p_lines) loop
    type_id := (item->>'balance_type_id')::uuid;
    select * into b from public.device_shift_balances
      where shift_id=s.id and balance_type_id=type_id for update;
    if not found or b.actual_closing is not null
      or coalesce(item->>'reported_amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$'
      or coalesce(item->>'closing_amount','') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$'
    then raise exception 'Enter valid reported and closing amounts for each balance type'; end if;
    select name into type_name from public.balance_types where id=type_id and company_id=s.company_id;
    insert into public.device_shift_report_lines(company_id,report_id,balance_type_id,label,amount)
      values(s.company_id,report_id,type_id,type_name,(item->>'reported_amount')::numeric(20,2));
    update public.device_shift_balances
      set actual_closing=(item->>'closing_amount')::numeric(20,2)
      where id=b.id;
  end loop;
  update public.device_shifts set status='closing_review',ended_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.report_submitted',jsonb_build_object('report_id',report_id));
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.closing_submitted',
    jsonb_build_object('business_date',s.business_date,'period',s.period));
  return report_id;
end $$;
revoke all on function public.submit_device_shift(uuid,jsonb,text) from public;
grant execute on function public.submit_device_shift(uuid,jsonb,text) to authenticated;

commit;
