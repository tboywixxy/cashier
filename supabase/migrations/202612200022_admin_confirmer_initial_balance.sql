-- Initial confirmer balances are created only by a company admin.
-- Existing amounts and historical transfers are not modified.
begin;

-- Disable the old self-service path, including for already-deployed clients.
create or replace function public.set_confirmer_initial_balance(p_type uuid, p_amount numeric)
returns void language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'Only an administrator can set the initial balance' using errcode = '42501';
end $$;
revoke all on function public.set_confirmer_initial_balance(uuid, numeric) from public, anon, authenticated;

create function public.admin_set_confirmer_initial_balance(p_confirmer uuid, p_type uuid, p_amount numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare
  company uuid := public.app_company_id();
  initial_id uuid;
begin
  if company is null or public.app_role() <> 'company_admin' or not public.app_entitled(company)
    or p_confirmer is null or p_type is null or p_amount is null
    or p_amount::text in ('NaN', 'Infinity', '-Infinity')
    or p_amount < 0 or p_amount >= 1000000000000000000::numeric
    or p_amount <> round(p_amount, 2)
  then
    raise exception 'Invalid initial balance' using errcode = '22023';
  end if;

  perform 1 from public.profiles
    where id = p_confirmer and company_id = company and role = 'confirmer' and active
    for share;
  if not found then raise exception 'Choose an active confirmer in your company' using errcode = '22023'; end if;

  perform 1 from public.balance_types
    where id = p_type and company_id = company and active
    for share;
  if not found then raise exception 'Choose an active balance type in your company' using errcode = '22023'; end if;

  -- Share the same lock as allocation and correction paths for this balance.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || p_confirmer::text || p_type::text, 2));
  insert into public.confirmer_initial_balances(company_id, confirmer_id, balance_type_id, amount, created_by)
    values(company, p_confirmer, p_type, p_amount, auth.uid()) returning id into initial_id;
  perform public.device_audit(company, initial_id, p_confirmer, 'transfer.initial_balance_set',
    jsonb_build_object('balance_type_id', p_type, 'amount', p_amount::text,
      'affected_name', (select full_name from public.profiles where id = p_confirmer)));
end $$;
revoke all on function public.admin_set_confirmer_initial_balance(uuid, uuid, numeric) from public, anon;
grant execute on function public.admin_set_confirmer_initial_balance(uuid, uuid, numeric) to authenticated;
commit;
