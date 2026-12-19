-- Require a separate explanation for every difference and reject stale reviews.
-- Migration 015 supplies the immutable reconciliation exclusion history.
begin;

do $$
begin
  if pg_catalog.to_regclass('public.reconciliation_exclusion_events') is null
    or not exists (select 1 from pg_catalog.pg_trigger where tgname='guard_shift_pending_receipts' and tgrelid='public.device_shifts'::regclass and not tgisinternal)
    or not exists (select 1 from pg_catalog.pg_attribute where attrelid='public.device_shift_report_lines'::regclass and attname='balance_type_id' and not attisdropped) then
    raise exception 'Apply migrations through 202612180015 before the shift review update';
  end if;
end $$;

create function public.shift_review_capability() returns boolean
language sql stable security definer set search_path='' as $$
  select public.app_role()='company_admin' and public.app_company_id() is not null
$$;
revoke all on function public.shift_review_capability() from public;
grant execute on function public.shift_review_capability() to authenticated;

create function public.shift_exclusion_status(p_shifts uuid[]) returns table(shift_id uuid,has_exclusions boolean)
language plpgsql stable security definer set search_path='' as $$
begin
  if public.app_role()<>'company_admin' or public.app_company_id() is null then raise exception 'Not allowed'; end if;
  return query select s.id,exists(select 1 from public.allocations a where a.device_shift_id=s.id and
    coalesce((select e.excluded from public.reconciliation_exclusion_events e
      where e.company_id=s.company_id and e.target_kind='allocation' and e.target_id=a.id order by e.id desc limit 1),false))
    from public.device_shifts s where s.company_id=public.app_company_id() and s.id=any(p_shifts);
end $$;
revoke all on function public.shift_exclusion_status(uuid[]) from public;
grant execute on function public.shift_exclusion_status(uuid[]) to authenticated;

create function public.review_device_shift_v2(p_shift uuid,p_note text,p_reviews jsonb,p_exclusions_ack boolean)
returns void language plpgsql security definer set search_path='' as $$
declare s public.device_shifts%rowtype; b public.device_shift_balances%rowtype;
  reported numeric; received numeric; expected numeric; actual numeric; entry jsonb;
  expected_text text; actual_text text; explanation text; has_exclusions boolean; balance_count integer;
begin
  select * into s from public.device_shifts where id=p_shift and company_id=public.app_company_id() for update;
  if not found or public.app_role()<>'company_admin' or not public.app_entitled(s.company_id)
    or s.status not in ('handover_review','closing_review') then raise exception 'Cannot review shift'; end if;
  if jsonb_typeof(p_reviews) is distinct from 'object' or length(coalesce(p_note,''))>500 then
    raise exception 'Invalid shift review';
  end if;

  -- Serialize with transfer responses, amount corrections, and report corrections.
  perform 1 from public.allocations a where a.device_shift_id=s.id order by a.id for update;
  perform 1 from public.device_shift_report_lines l join public.device_shift_reports r on r.id=l.report_id
    where r.shift_id=s.id order by l.id for update of l;
  select count(*) into balance_count from public.device_shift_balances where shift_id=s.id;
  if balance_count=0 or (select count(*) from jsonb_object_keys(p_reviews))<>balance_count then
    raise exception 'Review every balance type and refresh the shift';
  end if;
  select exists(select 1 from public.allocations a where a.device_shift_id=s.id and
    coalesce((select e.excluded from public.reconciliation_exclusion_events e
      where e.company_id=s.company_id and e.target_kind='allocation' and e.target_id=a.id order by e.id desc limit 1),false))
    into has_exclusions;
  if has_exclusions and p_exclusions_ack is distinct from true then
    raise exception 'Acknowledge excluded transfers before approving';
  end if;

  for b in select * from public.device_shift_balances where shift_id=s.id order by balance_type_id for update loop
    entry := p_reviews->b.balance_type_id::text;
    if jsonb_typeof(entry) is distinct from 'object' or jsonb_typeof(entry->'note') is distinct from 'string' then raise exception 'Review every balance type and refresh the shift'; end if;
    if s.status='handover_review' then
      expected := b.previous_closing; actual := b.opening_amount;
    else
      select coalesce((select c.corrected_amount from public.device_report_corrections c where c.line_id=l.id order by c.created_at desc,c.id desc limit 1),l.amount)
        into reported from public.device_shift_reports r join public.device_shift_report_lines l on l.report_id=r.id
        where r.shift_id=s.id and l.balance_type_id=b.balance_type_id;
      select coalesce(sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by c.created_at desc,c.id desc limit 1),a.amount)),0)
        into received from public.allocations a where a.device_shift_id=s.id and a.balance_type_id=b.balance_type_id
          and (exists(select 1 from public.acknowledgements k where k.allocation_id=a.id and k.status='received')
            or (not exists(select 1 from public.acknowledgements k where k.allocation_id=a.id) and
              (select tr.status from public.transfer_responses tr where tr.allocation_id=a.id order by tr.created_at desc,tr.id desc limit 1)='confirmed'));
      if reported is null or b.actual_closing is null then
        raise exception 'Reconciliation is unavailable for a balance type; link the report and closing before approving';
      end if;
      expected := b.opening_amount+received-reported; actual := b.actual_closing;
      if coalesce(entry->>'opening','') !~ '^[0-9]+(\.[0-9]{1,2})?$'
        or coalesce(entry->>'received','') !~ '^[0-9]+(\.[0-9]{1,2})?$'
        or coalesce(entry->>'reported','') !~ '^[0-9]+(\.[0-9]{1,2})?$'
        or b.opening_amount is distinct from (entry->>'opening')::numeric
        or received is distinct from (entry->>'received')::numeric
        or reported is distinct from (entry->>'reported')::numeric then
        raise exception 'Shift figures changed; refresh and review them again';
      end if;
    end if;
    expected_text := entry->>'expected'; actual_text := entry->>'actual';
    if (expected_text is not null and expected_text !~ '^-?[0-9]+(\.[0-9]{1,2})?$')
      or actual_text is null or actual_text !~ '^-?[0-9]+(\.[0-9]{1,2})?$'
      or expected is distinct from expected_text::numeric or actual is distinct from actual_text::numeric then
      raise exception 'Shift figures changed; refresh and review them again';
    end if;
    explanation := trim(coalesce(entry->>'note',''));
    if length(explanation)>500 or ((expected is null or expected<>actual) and explanation='') then
      raise exception 'A separate review note is required for each balance difference';
    end if;
    if s.status='handover_review' then
      update public.device_shift_balances set opening_reviewed_by=auth.uid(),opening_reviewed_at=now(),
        opening_review_note=case when explanation<>'' then explanation else trim(coalesce(p_note,'')) end where id=b.id;
    else
      update public.device_shift_balances set expected_closing=expected,closing_reviewed_by=auth.uid(),closing_reviewed_at=now(),
        closing_review_note=case when explanation<>'' then explanation else trim(coalesce(p_note,'')) end where id=b.id;
    end if;
  end loop;
  update public.device_shifts set status=case when s.status='handover_review' then 'open' else 'closed' end where id=s.id;
  perform public.device_audit(s.company_id,s.id,s.cashier_id,'device.shift_reviewed',
    jsonb_build_object('stage',s.status,'note',trim(coalesce(p_note,'')),'balance_reviews',p_reviews,'excluded_transfers_acknowledged',has_exclusions));
end $$;
revoke all on function public.review_device_shift_v2(uuid,text,jsonb,boolean) from public;
grant execute on function public.review_device_shift_v2(uuid,text,jsonb,boolean) to authenticated;

-- Old callers cannot bypass the per-balance review.
create or replace function public.review_device_shift(p_shift uuid,p_note text) returns void
language plpgsql security definer set search_path='' as $$
begin raise exception 'Use the updated shift review to approve each balance type'; end $$;

-- A correction after approval changes the reviewed figures, so reopen that
-- shift and preserve its former approval in the audit trail.
create or replace function public.correct_device_report_line(p_line uuid,p_amount numeric,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare line public.device_shift_report_lines%rowtype; shift public.device_shifts%rowtype;
  old_amount numeric(20,2); previous_review jsonb;
begin
  if public.app_role()<>'company_admin' then raise exception 'Not allowed'; end if;
  select * into line from public.device_shift_report_lines where id=p_line and company_id=public.app_company_id();
  if not found or p_amount is null or p_amount<0 or p_amount<>round(p_amount,2)
    or length(trim(coalesce(p_reason,'')))=0 or not public.app_entitled(line.company_id) then raise exception 'Invalid correction'; end if;
  select s.* into shift from public.device_shifts s join public.device_shift_reports r on r.shift_id=s.id
    where r.id=line.report_id and s.company_id=line.company_id for update of s;
  if not found then raise exception 'Shift not found'; end if;
  select * into line from public.device_shift_report_lines where id=p_line and company_id=shift.company_id for update;
  select coalesce((select corrected_amount from public.device_report_corrections where line_id=line.id order by created_at desc,id desc limit 1),line.amount) into old_amount;
  if old_amount=p_amount then raise exception 'Correction must change the amount'; end if;
  if shift.status='closed' then
    if not exists(select 1 from public.device_shift_balances b where b.shift_id=shift.id)
      or exists(select 1 from public.device_shift_balances b where b.shift_id=shift.id and
        (b.actual_closing is null or not exists(select 1 from public.device_shift_reports r join public.device_shift_report_lines l on l.report_id=r.id
          where r.shift_id=shift.id and l.balance_type_id=b.balance_type_id))) then
      raise exception 'This legacy shift cannot be reopened until every report line and closing balance is linked';
    end if;
    select jsonb_agg(jsonb_build_object('balance_type_id',b.balance_type_id,'expected_closing',b.expected_closing,
      'actual_closing',b.actual_closing,'reviewed_by',b.closing_reviewed_by,'reviewed_at',b.closing_reviewed_at,'review_note',b.closing_review_note))
      into previous_review from public.device_shift_balances b where b.shift_id=shift.id;
    update public.device_shifts set status='closing_review' where id=shift.id;
    update public.device_shift_balances set expected_closing=null,closing_reviewed_by=null,closing_reviewed_at=null,closing_review_note='' where shift_id=shift.id;
    perform public.device_audit(line.company_id,shift.id,shift.cashier_id,'device.shift_review_reopened',
      jsonb_build_object('line_id',line.id,'reason',trim(p_reason),'previous_review',previous_review));
  end if;
  insert into public.device_report_corrections(company_id,line_id,previous_amount,corrected_amount,reason,author_id)
    values(line.company_id,line.id,old_amount,p_amount,trim(p_reason),auth.uid());
  perform public.device_audit(line.company_id,shift.id,shift.cashier_id,'device.report_corrected',
    jsonb_build_object('line_id',line.id,'label',line.label,'before',old_amount::text,'after',p_amount::text,'reason',trim(p_reason)));
end $$;
commit;
