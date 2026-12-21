-- Edit all standing device shifts for one cashier in a single transaction.
begin;

create or replace function public.set_cashier_shift_assignments(p_cashier uuid, p_slots jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  company uuid := public.app_company_id();
  slot jsonb;
  device_id uuid;
  removed public.device_shift_assignments%rowtype;
begin
  if public.app_role() <> 'company_admin' or not public.app_entitled(company)
     or p_slots is null or jsonb_typeof(p_slots) <> 'array'
     or not exists (select 1 from public.profiles where id = p_cashier and company_id = company and role = 'cashier' and active)
  then raise exception 'Invalid cashier shift assignment'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || ':cashier-shifts', 7));

  for slot in select value from jsonb_array_elements(p_slots)
  loop
    if jsonb_typeof(slot) <> 'object' or slot->>'device_id' is null
       or slot->>'period' is null or slot->>'period' not in ('morning', 'night')
    then raise exception 'Invalid device shift'; end if;
    begin
      device_id := (slot->>'device_id')::uuid;
    exception when invalid_text_representation then
      raise exception 'Invalid device shift';
    end;
    if not exists (select 1 from public.devices where id = device_id and company_id = company and active)
    then raise exception 'Invalid device shift'; end if;
  end loop;

  for removed in
    delete from public.device_shift_assignments a
    where a.company_id = company and a.cashier_id = p_cashier
      and exists (select 1 from public.devices d where d.id = a.device_id and d.company_id = company and d.active)
      and not exists (
        select 1 from jsonb_array_elements(p_slots) as selected_slot(value)
        where selected_slot.value->>'device_id' = a.device_id::text and selected_slot.value->>'period' = a.period
      )
    returning *
  loop
    perform public.device_audit(company, removed.id, p_cashier, 'device.shift_unassigned',
      jsonb_build_object('device_id', removed.device_id, 'period', removed.period));
  end loop;

  for slot in select distinct value from jsonb_array_elements(p_slots)
  loop
    if not exists (
      select 1 from public.device_shift_assignments a
      where a.company_id = company and a.device_id = (slot->>'device_id')::uuid
        and a.period = slot->>'period' and a.cashier_id = p_cashier
    ) then
      perform public.set_device_shift_assignment((slot->>'device_id')::uuid, p_cashier, slot->>'period');
    end if;
  end loop;
end $$;

revoke all on function public.set_cashier_shift_assignments(uuid,jsonb) from public;
grant execute on function public.set_cashier_shift_assignments(uuid,jsonb) to authenticated;

commit;
