-- Remove the starting-balance requirement while preserving historical values.
begin;
alter table public.device_shift_balances alter column opening_amount drop not null;

-- The app records staff-reported remaining balances. Without an opening balance,
-- a reliable available-funds ceiling cannot be derived from transfer records.
create or replace function public.reserve_confirmer_allocation() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.company_id::text || new.created_by::text || new.balance_type_id::text,2));
  return new;
end $$;

create function public.start_cashier_shift_without_opening(p_assignment uuid,p_date date)
returns uuid language plpgsql security definer set search_path='' as $$
declare shift_id uuid; s public.device_shifts%rowtype; count_types integer;
begin
  if public.app_role()<>'cashier' or auth.uid() is null or p_date is null then raise exception 'Invalid shift'; end if;
  shift_id:=public.ensure_assigned_device_shift(p_assignment,p_date);
  select * into s from public.device_shifts where id=shift_id and cashier_id=auth.uid() and company_id=public.app_company_id() for update;
  if not found or not public.app_entitled(s.company_id) then raise exception 'Cannot start shift'; end if;
  if s.status='open' then return shift_id; end if;
  if s.status<>'assigned' then raise exception 'Cannot start shift'; end if;
  select count(*) into count_types from public.balance_types where company_id=s.company_id and active and lower(trim(name)) in ('naira','voda','mtn');
  if count_types=0 then raise exception 'No money types are available'; end if;
  insert into public.device_shift_balances(company_id,shift_id,balance_type_id,opening_amount,opening_reason)
    select s.company_id,s.id,t.id,null,'' from public.balance_types t where t.company_id=s.company_id and t.active and lower(trim(t.name)) in ('naira','voda','mtn');
  update public.device_shifts set status='open',started_at=now() where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.shift_opened',jsonb_build_object('business_date',s.business_date,'period',s.period));
  return shift_id;
end $$;
revoke all on function public.start_cashier_shift_without_opening(uuid,date) from public,anon;
grant execute on function public.start_cashier_shift_without_opening(uuid,date) to authenticated;
revoke execute on function public.start_simple_cashier_shift(uuid,date,jsonb) from authenticated;
revoke execute on function public.admin_set_confirmer_initial_balance(uuid,uuid,numeric) from authenticated;
revoke execute on function public.correct_confirmer_initial(uuid,numeric,text) from authenticated;
notify pgrst, 'reload schema';
commit;
