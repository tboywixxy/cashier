-- A cashier may correct only their own report lines for the company's current business date.
-- Company admins retain their ability to correct older records.
create or replace function public.validate_correction() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  target_company uuid;
  owner_id uuid;
  base_amount numeric(20,2);
  last_amount numeric(20,2);
  actor_role text;
  report_date date;
  company_timezone text;
begin
  actor_role := public.app_role();
  if new.target_kind = 'funding' then
    select company_id, created_by, amount into target_company, owner_id, base_amount from public.fundings where id = new.target_id;
  elsif new.target_kind = 'receipt' then
    select company_id, created_by, amount into target_company, owner_id, base_amount from public.receipts where id = new.target_id;
  elsif new.target_kind = 'allocation' then
    select company_id, created_by, amount into target_company, owner_id, base_amount from public.allocations where id = new.target_id;
  elsif new.target_kind = 'report_line' then
    select l.company_id, r.cashier_id, l.amount, r.business_date into target_company, owner_id, base_amount, report_date
      from public.report_lines l join public.daily_reports r on r.id = l.report_id where l.id = new.target_id;
  elsif new.target_kind = 'balance_snapshot' then
    select company_id, confirmer_id, amount into target_company, owner_id, base_amount
      from public.balance_snapshots where id = new.target_id;
  end if;
  if target_company is null or target_company is distinct from new.company_id or new.author_id is distinct from auth.uid() then
    raise exception 'Invalid correction target';
  end if;
  if actor_role <> 'company_admin' and not (owner_id = auth.uid() and actor_role in ('confirmer','cashier')) then
    raise exception 'Not allowed to correct this entry';
  end if;
  if actor_role = 'cashier' then
    select timezone into company_timezone from public.companies where id = target_company;
    if new.target_kind <> 'report_line' or report_date is distinct from (now() at time zone company_timezone)::date then
      raise exception 'This report can no longer be edited by the cashier';
    end if;
  end if;
  select corrected_amount into last_amount from public.corrections
    where target_kind = new.target_kind and target_id = new.target_id
    order by created_at desc, id desc limit 1;
  new.original_amount := coalesce(last_amount, base_amount);
  if new.original_amount = new.corrected_amount then raise exception 'Correction must change the amount'; end if;
  new.created_at := now();
  return new;
end $$;
