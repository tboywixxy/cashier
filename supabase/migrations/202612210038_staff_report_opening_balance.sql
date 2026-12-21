-- Add manual "Opening balance" reporting to staff_daily_money_reports so opening, received,
-- spent (cashiers), and closing (remaining) all live in one unified report table.
begin;

alter table public.staff_daily_money_reports
  add column if not exists opening numeric(20,2) check (opening >= 0);

drop function if exists public.record_staff_daily_money(date, uuid, uuid, numeric, numeric, text, numeric);
drop function if exists public.record_staff_daily_money(date, uuid, uuid, numeric, numeric, text, numeric, numeric);
create or replace function public.record_staff_daily_money(
  p_date date,
  p_shift uuid,
  p_type uuid,
  p_received numeric,
  p_remaining numeric,
  p_period text default 'morning',
  p_spent numeric default null,
  p_opening numeric default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid(); role_name text := public.app_role();
  result uuid; s public.device_shifts%rowtype; report_period text := coalesce(nullif(trim(p_period), ''), 'morning');
begin
  if company is null or actor is null or p_date is null or role_name not in ('confirmer', 'cashier') or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if p_received is null or p_received::text in ('NaN', 'Infinity', '-Infinity') or p_received < 0 or p_received <> round(p_received, 2) or p_received >= 1000000000000000000
    or p_remaining is null or p_remaining::text in ('NaN', 'Infinity', '-Infinity') or p_remaining < 0 or p_remaining <> round(p_remaining, 2) or p_remaining >= 1000000000000000000
    or (p_spent is not null and (p_spent::text in ('NaN', 'Infinity', '-Infinity') or p_spent < 0 or p_spent <> round(p_spent, 2) or p_spent >= 1000000000000000000))
    or (p_opening is not null and (p_opening::text in ('NaN', 'Infinity', '-Infinity') or p_opening < 0 or p_opening <> round(p_opening, 2) or p_opening >= 1000000000000000000))
  then
    raise exception 'Enter valid amounts';
  end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company and (active or role_name = 'cashier')) then
    raise exception 'Choose an active balance type';
  end if;
  if role_name = 'confirmer' then
    if p_shift is not null or p_spent is not null then raise exception 'Invalid report'; end if;
    if report_period not in ('morning', 'night') then raise exception 'Choose Morning or Night shift'; end if;
  else
    select * into s from public.device_shifts where id = p_shift and company_id = company and cashier_id = actor and business_date = p_date for update;
    if not found or s.status not in ('open', 'finished') or not exists(select 1 from public.device_shift_balances b where b.shift_id = s.id and b.balance_type_id = p_type) then
      raise exception 'This shift is not open';
    end if;
    report_period := s.period;
    if s.status = 'finished' then
      if not exists (select 1 from public.staff_daily_money_reports where shift_id = s.id and actor_id = actor and balance_type_id = p_type)
        or exists (select 1 from public.device_shifts where previous_shift_id = s.id) then
        raise exception 'This shift report can no longer be edited';
      end if;
      update public.device_shift_balances set actual_closing = p_remaining where shift_id = s.id and balance_type_id = p_type;
    else
      perform public.record_cashier_wallet(p_shift, p_type, p_remaining);
    end if;
  end if;
  insert into public.staff_daily_money_reports(company_id, actor_id, shift_id, period, business_date, balance_type_id, opening, received, remaining, spent)
    values(company, actor, p_shift, report_period, p_date, p_type, p_opening, p_received, p_remaining, p_spent) returning id into result;
  perform public.device_audit(company, result, actor, 'staff.money_reported',
    jsonb_strip_nulls(jsonb_build_object(
      'business_date', p_date,
      'shift_id', p_shift,
      'period', report_period,
      'balance_type_id', p_type,
      'opening', p_opening::text,
      'received', p_received::text,
      'spent', p_spent::text,
      'remaining', p_remaining::text
    )));
  return result;
end $$;
revoke all on function public.record_staff_daily_money(date, uuid, uuid, numeric, numeric, text, numeric, numeric) from public, anon;
grant execute on function public.record_staff_daily_money(date, uuid, uuid, numeric, numeric, text, numeric, numeric) to authenticated;

drop function if exists public.staff_daily_money_summary(date, uuid);
create or replace function public.staff_daily_money_summary(p_date date, p_shift uuid default null)
returns table(actor_id uuid, shift_id uuid, period text, balance_type_id uuid, opening text, received text, remaining text, spent text, reported_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); role_name text := public.app_role();
begin
  if company is null or p_date is null or role_name not in ('company_admin', 'confirmer', 'cashier') then raise exception 'Not allowed'; end if;
  return query select distinct on (r.actor_id, r.shift_id, r.period, r.balance_type_id)
    r.actor_id, r.shift_id, r.period, r.balance_type_id, r.opening::text, r.received::text, r.remaining::text, r.spent::text, r.created_at
    from public.staff_daily_money_reports r
    where r.company_id = company and r.business_date = p_date
      and (p_shift is null or r.shift_id = p_shift)
      and (role_name = 'company_admin' or r.actor_id = auth.uid())
    order by r.actor_id, r.shift_id, r.period, r.balance_type_id, r.created_at desc, r.id desc;
end $$;
revoke all on function public.staff_daily_money_summary(date, uuid) from public, anon;
grant execute on function public.staff_daily_money_summary(date, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
