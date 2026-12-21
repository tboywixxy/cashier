-- Allow company_admin to directly set/edit total amounts sent to confirmers per shift
-- (instead of only adding on top of previous totals).
begin;

create or replace function public.admin_set_funding_totals(
  p_date date,
  p_period text,
  p_rows jsonb
)
returns integer language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid();
  shift_period text := coalesce(nullif(trim(p_period), ''), 'morning');
  item jsonb; v_confirmer uuid; v_type uuid; v_target numeric;
  v_current numeric; v_delta numeric; v_eff numeric; v_reduce numeric; v_new_amount numeric;
  v_transfer_id uuid; v_rec record; changed integer := 0;
begin
  if public.app_role() <> 'company_admin' or company is null or actor is null or p_date is null or jsonb_typeof(p_rows) is distinct from 'array' or not public.app_entitled(company) then
    raise exception 'Not allowed';
  end if;
  if shift_period not in ('morning', 'night') then
    raise exception 'Choose Morning or Night shift';
  end if;

  for item in select value from jsonb_array_elements(p_rows) loop
    v_confirmer := (item->>'confirmer_id')::uuid;
    v_type := (item->>'balance_type_id')::uuid;
    v_target := (item->>'amount')::numeric;
    if v_confirmer is null or v_type is null or v_target is null or v_target::text in ('NaN', 'Infinity', '-Infinity') or v_target < 0 or v_target <> round(v_target, 2) or v_target >= 1000000000000000000 then
      raise exception 'Enter valid amounts';
    end if;
    if not exists(select 1 from public.profiles where id = v_confirmer and company_id = company and role = 'confirmer' and active) then
      raise exception 'Choose an active confirmer';
    end if;
    if not exists(select 1 from public.balance_types where id = v_type and company_id = company and active) then
      raise exception 'Choose an active balance type';
    end if;

    select coalesce(sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'funding' and c.target_id = f.id order by c.created_at desc, c.id desc limit 1), f.amount)), 0)
      into v_current
    from public.fundings f
    where f.company_id = company and f.confirmer_id = v_confirmer and f.business_date = p_date and f.period = shift_period and f.balance_type_id = v_type
      and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_id = f.id order by e.id desc limit 1), false) = false;

    if v_target > v_current then
      insert into public.fundings(company_id, confirmer_id, balance_type_id, business_date, period, amount, created_by)
        values(company, v_confirmer, v_type, p_date, shift_period, v_target - v_current, actor) returning id into v_transfer_id;
      insert into public.transfer_responses(company_id, funding_id, status, actor_id) values(company, v_transfer_id, 'recorded', actor);
      changed := changed + 1;
    elsif v_target < v_current then
      perform set_config('app.admin_report_edit', '1', true);
      v_delta := v_current - v_target;
      for v_rec in
        select f.id, coalesce((select c.corrected_amount from public.corrections c where c.target_kind = 'funding' and c.target_id = f.id order by c.created_at desc, c.id desc limit 1), f.amount) as eff
        from public.fundings f
        where f.company_id = company and f.confirmer_id = v_confirmer and f.business_date = p_date and f.period = shift_period and f.balance_type_id = v_type
          and coalesce((select e.excluded from public.reconciliation_exclusion_events e where e.company_id = company and e.target_id = f.id order by e.id desc limit 1), false) = false
        order by f.created_at desc, f.id desc
      loop
        exit when v_delta <= 0;
        v_eff := v_rec.eff;
        if v_eff > 0 then
          v_reduce := least(v_eff, v_delta);
          v_new_amount := v_eff - v_reduce;
          insert into public.corrections(company_id, target_kind, target_id, original_amount, corrected_amount, reason, author_id)
            values(company, 'funding', v_rec.id, v_eff, v_new_amount, 'Admin edited amount sent to confirmer', actor);
          v_delta := v_delta - v_reduce;
        end if;
      end loop;
      changed := changed + 1;
    end if;
  end loop;

  return changed;
end $$;
revoke all on function public.admin_set_funding_totals(date, text, jsonb) from public, anon;
grant execute on function public.admin_set_funding_totals(date, text, jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
