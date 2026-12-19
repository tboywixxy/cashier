-- Require an explanation when the calculated closing differs from the device,
-- or when an older free-text report cannot be matched to a balance type.
begin;
create or replace function public.review_device_shift(p_shift uuid,p_note text) returns void
language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; b public.device_shift_balances%rowtype;
  reported numeric; received numeric; expected numeric;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or public.app_role() <> 'company_admin' or not public.app_entitled(s.company_id) or s.status not in ('handover_review','closing_review') then raise exception 'Cannot review shift'; end if;
  if s.status='handover_review' then
    if length(trim(coalesce(p_note,'')))=0 and exists(select 1 from public.device_shift_balances where shift_id=s.id and (previous_closing is null or previous_closing<>opening_amount)) then raise exception 'Review note required for a difference'; end if;
    update public.device_shift_balances set opening_reviewed_by=auth.uid(),opening_reviewed_at=now(),opening_review_note=trim(coalesce(p_note,'')) where shift_id=s.id;
    update public.device_shifts set status='open' where id=s.id;
  else
    for b in select * from public.device_shift_balances where shift_id=s.id for update loop
      select coalesce((select c.corrected_amount from public.device_report_corrections c where c.line_id=l.id order by c.created_at desc,c.id desc limit 1),l.amount)
        into reported from public.device_shift_reports r join public.device_shift_report_lines l on l.report_id=r.id
        where r.shift_id=s.id and l.balance_type_id=b.balance_type_id;
      select coalesce(sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount)),0)
        into received from public.allocations a where a.device_shift_id=s.id and a.balance_type_id=b.balance_type_id
        and (exists(select 1 from public.acknowledgements k where k.allocation_id=a.id and k.status='received')
          or (not exists(select 1 from public.acknowledgements k where k.allocation_id=a.id) and
            (select tr.status from public.transfer_responses tr where tr.allocation_id=a.id order by tr.created_at desc,tr.id desc limit 1)='confirmed'));
      expected := case when reported is null then null else b.opening_amount+received-reported end;
      if (expected is null or b.actual_closing is null or expected<>b.actual_closing) and length(trim(coalesce(p_note,'')))=0 then
        raise exception 'Review note required for a difference or unmatched report';
      end if;
      update public.device_shift_balances set expected_closing=expected,closing_reviewed_by=auth.uid(),closing_reviewed_at=now(),closing_review_note=trim(coalesce(p_note,'')) where id=b.id;
    end loop;
    update public.device_shifts set status='closed' where id=s.id;
  end if;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.shift_reviewed',jsonb_build_object('stage',s.status,'note',trim(coalesce(p_note,''))));
end $$;
commit;
