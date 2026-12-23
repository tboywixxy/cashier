-- Allow company_admin to edit and accept differences on unclaimed open device shifts
-- (where a confirmer sent money to a device before any cashier claimed the shift).
begin;

alter table public.staff_daily_money_reports alter column actor_id drop not null;
alter table public.staff_daily_money_reports
  drop constraint if exists staff_daily_money_reports_actor_or_shift;
alter table public.staff_daily_money_reports
  add constraint staff_daily_money_reports_actor_or_shift
  check (actor_id is not null or shift_id is not null);

drop function if exists public.staff_daily_money_summary(date, uuid);
create or replace function public.staff_daily_money_summary(p_date date, p_shift uuid default null)
returns table(actor_id uuid, shift_id uuid, period text, balance_type_id uuid, opening text, received text, remaining text, spent text, reported_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); role_name text := public.app_role();
begin
  if company is null or p_date is null or role_name not in ('company_admin', 'confirmer', 'cashier') then raise exception 'Not allowed'; end if;
  return query select distinct on (
    case when r.shift_id is null then r.actor_id else null end,
    r.shift_id,
    r.period,
    r.balance_type_id
  )
    coalesce(s.cashier_id, r.actor_id) as actor_id,
    r.shift_id,
    r.period,
    r.balance_type_id,
    r.opening::text,
    r.received::text,
    r.remaining::text,
    r.spent::text,
    r.created_at
    from public.staff_daily_money_reports r
    left join public.device_shifts s on s.id = r.shift_id
    where r.company_id = company and r.business_date = p_date
      and (p_shift is null or r.shift_id = p_shift)
      and (
        role_name = 'company_admin'
        or r.actor_id = auth.uid()
        or (r.shift_id is not null and s.cashier_id = auth.uid())
      )
    order by
      case when r.shift_id is null then r.actor_id else null end,
      r.shift_id,
      r.period,
      r.balance_type_id,
      r.created_at desc,
      r.id desc;
end $$;
revoke all on function public.staff_daily_money_summary(date, uuid) from public, anon;
grant execute on function public.staff_daily_money_summary(date, uuid) to authenticated;

create or replace function public.admin_edit_staff_report(
  p_date date,
  p_period text,
  p_person uuid,
  p_shift uuid,
  p_type uuid,
  p_opening numeric,
  p_received numeric,
  p_remaining numeric,
  p_spent numeric default null,
  p_sent numeric default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid();
  report_period text := coalesce(nullif(trim(p_period), ''), 'morning');
  s public.device_shifts%rowtype; result uuid;
  v_current numeric := 0; v_delta numeric; v_eff numeric; v_reduce numeric; v_new_amount numeric;
  v_transfer_id uuid; v_sender uuid; v_rec record;
  v_actor uuid;
  editor_name text; affected_name text;
begin
  if public.app_role() <> 'company_admin' or company is null or actor is null or p_date is null or (p_shift is null and p_person is null) or p_type is null or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if report_period not in ('morning', 'night') then
    raise exception 'Choose Morning or Night shift';
  end if;
  if p_received is null or p_received::text in ('NaN', 'Infinity', '-Infinity') or p_received < 0 or p_received <> round(p_received, 2) or p_received >= 1000000000000000000
    or p_remaining is null or p_remaining::text in ('NaN', 'Infinity', '-Infinity') or p_remaining < 0 or p_remaining <> round(p_remaining, 2) or p_remaining >= 1000000000000000000
    or (p_opening is not null and (p_opening::text in ('NaN', 'Infinity', '-Infinity') or p_opening < 0 or p_opening <> round(p_opening, 2) or p_opening >= 1000000000000000000))
    or (p_spent is not null and (p_spent::text in ('NaN', 'Infinity', '-Infinity') or p_spent < 0 or p_spent <> round(p_spent, 2) or p_spent >= 1000000000000000000))
    or (p_sent is not null and (p_sent::text in ('NaN', 'Infinity', '-Infinity') or p_sent < 0 or p_sent <> round(p_sent, 2) or p_sent >= 1000000000000000000))
  then
    raise exception 'Enter valid amounts';
  end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company) then
    raise exception 'Invalid balance type';
  end if;

  if p_shift is null then
    if p_spent is not null then raise exception 'Invalid report'; end if;
    if not exists(select 1 from public.profiles where id = p_person and company_id = company and role = 'confirmer') then
      raise exception 'Invalid confirmer';
    end if;
    v_actor := p_person;
    if p_sent is not null then
      select coalesce(sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'funding' and c.target_id = f.id order by c.created_at desc, c.id desc limit 1), f.amount)), 0)
        into v_current
      from public.fundings f
      where f.company_id = company and f.confirmer_id = p_person and f.business_date = p_date and f.period = report_period and f.balance_type_id = p_type
        and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_id = f.id order by e.id desc limit 1), false) = false;
      if p_sent > v_current then
        insert into public.fundings(company_id, confirmer_id, balance_type_id, business_date, period, amount, created_by)
          values(company, p_person, p_type, p_date, report_period, p_sent - v_current, actor) returning id into v_transfer_id;
        insert into public.transfer_responses(company_id, funding_id, status, actor_id) values(company, v_transfer_id, 'recorded', actor);
      elsif p_sent < v_current then
        perform set_config('app.admin_report_edit', '1', true);
        v_delta := v_current - p_sent;
        for v_rec in
          select f.id, coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'funding' and c.target_id = f.id order by c.created_at desc, c.id desc limit 1), f.amount) as eff
          from public.fundings f
          where f.company_id = company and f.confirmer_id = p_person and f.business_date = p_date and f.period = report_period and f.balance_type_id = p_type
            and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_id = f.id order by e.id desc limit 1), false) = false
          order by f.created_at desc, f.id desc
        loop
          exit when v_delta <= 0;
          v_eff := v_rec.eff;
          if v_eff > 0 then
            v_reduce := least(v_eff, v_delta);
            v_new_amount := v_eff - v_reduce;
            insert into public.corrections(company_id, target_kind, target_id, original_amount, corrected_amount, reason, author_id)
              values(company, 'funding', v_rec.id, v_eff, v_new_amount, 'Admin edited report table', actor);
            v_delta := v_delta - v_reduce;
          end if;
        end loop;
      end if;
    end if;
  else
    select * into s from public.device_shifts
      where id = p_shift and company_id = company and business_date = p_date
        and cashier_id is not distinct from p_person
      for update;
    if not found then raise exception 'Invalid shift'; end if;
    report_period := s.period;
    v_actor := s.cashier_id;
    insert into public.device_shift_balances(company_id, shift_id, balance_type_id, opening_amount, opening_reason, actual_closing)
      values(company, s.id, p_type, p_opening, '', p_remaining)
      on conflict (shift_id, balance_type_id) do update set opening_amount = excluded.opening_amount, actual_closing = excluded.actual_closing;
    if p_sent is not null then
      select coalesce(sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'allocation' and c.target_id = a.id order by c.created_at desc, c.id desc limit 1), a.amount)), 0)
        into v_current
      from public.allocations a
      where a.company_id = company and a.device_shift_id = p_shift and a.balance_type_id = p_type
        and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_id = a.id order by e.id desc limit 1), false) = false;
      if p_sent > v_current then
        select a.created_by into v_sender from public.allocations a where a.company_id = company and a.device_shift_id = p_shift order by a.created_at desc, a.id desc limit 1;
        if v_sender is null then
          select p.id into v_sender from public.profiles p where p.company_id = company and p.role = 'confirmer' and p.active order by p.created_at asc limit 1;
        end if;
        v_sender := coalesce(v_sender, actor);
        insert into public.allocations(company_id, cashier_id, business_date, device_shift_id, balance_type_id, amount, created_by)
          values(company, s.cashier_id, p_date, p_shift, p_type, p_sent - v_current, v_sender) returning id into v_transfer_id;
        insert into public.transfer_responses(company_id, allocation_id, status, actor_id) values(company, v_transfer_id, 'recorded', actor);
      elsif p_sent < v_current then
        perform set_config('app.admin_report_edit', '1', true);
        v_delta := v_current - p_sent;
        for v_rec in
          select a.id, coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'allocation' and c.target_id = a.id order by c.created_at desc, c.id desc limit 1), a.amount) as eff
          from public.allocations a
          where a.company_id = company and a.device_shift_id = p_shift and a.balance_type_id = p_type
            and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_id = a.id order by e.id desc limit 1), false) = false
          order by a.created_at desc, a.id desc
        loop
          exit when v_delta <= 0;
          v_eff := v_rec.eff;
          if v_eff > 0 then
            v_reduce := least(v_eff, v_delta);
            v_new_amount := v_eff - v_reduce;
            insert into public.corrections(company_id, target_kind, target_id, original_amount, corrected_amount, reason, author_id)
              values(company, 'allocation', v_rec.id, v_eff, v_new_amount, 'Admin edited report table', actor);
            v_delta := v_delta - v_reduce;
          end if;
        end loop;
      end if;
    end if;
  end if;

  insert into public.staff_daily_money_reports(company_id, actor_id, shift_id, period, business_date, balance_type_id, opening, received, remaining, spent)
    values(company, v_actor, p_shift, report_period, p_date, p_type, p_opening, p_received, p_remaining, p_spent) returning id into result;

  select full_name into editor_name from public.profiles where id = actor;
  if v_actor is not null then
    select full_name into affected_name from public.profiles where id = v_actor;
  end if;
  insert into public.audit_events(company_id, actor_id, affected_actor_id, action, subject_id, details)
    values(company, actor, v_actor, 'staff.money_reported', result,
      jsonb_strip_nulls(jsonb_build_object(
        'actor_name', editor_name,
        'affected_name', affected_name,
        'admin_edit', true,
        'business_date', p_date,
        'shift_id', p_shift,
        'period', report_period,
        'balance_type_id', p_type,
        'opening', p_opening::text,
        'sent', p_sent::text,
        'received', p_received::text,
        'spent', p_spent::text,
        'remaining', p_remaining::text
      )));
  return result;
end $$;
revoke all on function public.admin_edit_staff_report(date, text, uuid, uuid, uuid, numeric, numeric, numeric, numeric, numeric) from public, anon;
grant execute on function public.admin_edit_staff_report(date, text, uuid, uuid, uuid, numeric, numeric, numeric, numeric, numeric) to authenticated;

alter table public.accepted_report_differences alter column person_id drop not null;
alter table public.accepted_report_differences
  drop constraint if exists accepted_report_differences_person_or_shift;
alter table public.accepted_report_differences
  add constraint accepted_report_differences_person_or_shift
  check (person_id is not null or (stage = 'cashier' and shift_id is not null));

drop index if exists public.accepted_report_diff_unique;
create unique index accepted_report_diff_unique
  on public.accepted_report_differences (
    company_id,
    business_date,
    period,
    stage,
    coalesce(person_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(shift_id, '00000000-0000-0000-0000-000000000000'::uuid),
    balance_type_id
  );

create or replace function public.admin_accept_report_difference(
  p_date date,
  p_period text,
  p_stage text,
  p_person uuid,
  p_shift uuid,
  p_type uuid
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid();
  result uuid; editor_name text; affected_name text;
begin
  if public.app_role() <> 'company_admin' or company is null or actor is null or p_date is null or p_type is null or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if p_period not in ('morning', 'night') or p_stage not in ('confirmer', 'cashier') then
    raise exception 'Invalid report selection';
  end if;
  if p_person is null and not (p_stage = 'cashier' and p_shift is not null) then
    raise exception 'Not allowed';
  end if;

  select id into result
  from public.accepted_report_differences
  where company_id = company
    and business_date = p_date
    and period = p_period
    and stage = p_stage
    and person_id is not distinct from p_person
    and shift_id is not distinct from p_shift
    and balance_type_id = p_type;

  if result is null then
    insert into public.accepted_report_differences(company_id, business_date, period, stage, person_id, shift_id, balance_type_id, accepted_by)
      values(company, p_date, p_period, p_stage, p_person, p_shift, p_type, actor)
      returning id into result;
  else
    update public.accepted_report_differences set accepted_by = actor, accepted_at = now() where id = result;
  end if;

  select full_name into editor_name from public.profiles where id = actor;
  if p_person is not null then
    select full_name into affected_name from public.profiles where id = p_person;
  end if;
  insert into public.audit_events(company_id, actor_id, affected_actor_id, action, subject_id, details)
    values(company, actor, p_person, 'admin.difference_accepted', result,
      jsonb_strip_nulls(jsonb_build_object(
        'actor_name', editor_name,
        'affected_name', affected_name,
        'business_date', p_date,
        'period', p_period,
        'stage', p_stage,
        'shift_id', p_shift,
        'balance_type_id', p_type
      )));
  return result;
end $$;
revoke all on function public.admin_accept_report_difference(date, text, text, uuid, uuid, uuid) from public, anon;
grant execute on function public.admin_accept_report_difference(date, text, text, uuid, uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
