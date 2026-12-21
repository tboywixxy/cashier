-- Allow a confirmer to correct their own recorded allocation until the cashier acknowledges it.
create or replace function public.guard_transfer_correction() returns trigger language plpgsql security definer set search_path='' as $$
declare response public.transfer_responses%rowtype; owner_id uuid; company uuid; type_id uuid; prior numeric; remaining numeric;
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
  if response.id is not null and (
    response.status = 'confirmed'
    or (response.status = 'recorded' and not (new.target_kind='allocation' and public.app_role()='confirmer' and owner_id=auth.uid()))
    or exists(select 1 from public.transfer_problem_reviews where response_id=response.id)
    or (public.app_role()<>'company_admin' and not (new.target_kind='allocation' and public.app_role()='confirmer' and owner_id=auth.uid() and response.status in ('recorded','disputed')))
  ) then raise exception 'Confirmed or reviewed transfers cannot be changed'; end if;
  if new.target_kind='allocation' then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || owner_id::text || type_id::text,2));
    select coalesce((select corrected_amount from public.corrections where target_kind='allocation' and target_id=new.target_id order by created_at desc,id desc limit 1),prior) into prior;
    if new.corrected_amount>prior then
      remaining := public.confirmer_balance_for(company,owner_id,type_id);
      if remaining is null or remaining<new.corrected_amount-prior then raise exception 'Insufficient available balance for correction'; end if;
    end if;
  end if;
  return new;
end $$;


-- Allow the owner to revise a finished report before a later shift uses its closing balance.
create or replace function public.record_staff_daily_money(
  p_date date,
  p_shift uuid,
  p_type uuid,
  p_received numeric,
  p_remaining numeric,
  p_period text default 'morning'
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
  then
    raise exception 'Enter valid amounts';
  end if;
  if not exists(select 1 from public.balance_types where id = p_type and company_id = company and (active or role_name = 'cashier') and lower(trim(name)) in ('naira', 'voda', 'mtn')) then
    raise exception 'Choose Naira, Voda or MTN';
  end if;
  if role_name = 'confirmer' then
    if p_shift is not null then raise exception 'Invalid report'; end if;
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
  insert into public.staff_daily_money_reports(company_id, actor_id, shift_id, period, business_date, balance_type_id, received, remaining)
    values(company, actor, p_shift, report_period, p_date, p_type, p_received, p_remaining) returning id into result;
  perform public.device_audit(company, result, actor, 'staff.money_reported',
    jsonb_build_object('business_date', p_date, 'shift_id', p_shift, 'period', report_period, 'balance_type_id', p_type, 'received', p_received::text, 'remaining', p_remaining::text));
  return result;
end $$;

