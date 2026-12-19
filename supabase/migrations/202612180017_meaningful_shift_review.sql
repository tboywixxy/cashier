-- Strengthen per-balance explanations without changing existing records.
begin;
do $$ begin
  if pg_catalog.to_regprocedure('public.review_device_shift_v2(uuid,text,jsonb,boolean)') is null
     or pg_catalog.to_regprocedure('public.shift_exclusion_status(uuid[])') is null then
    raise exception 'Apply migration 202612180016 before this shift review update';
  end if;
end $$;

create or replace function public.review_device_shift_v2(p_shift uuid,p_note text,p_reviews jsonb,p_exclusions_ack boolean)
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
    if length(explanation)>500 or ((expected is null or expected<>actual) and
      (char_length(regexp_replace(explanation, '[[:space:]]+', ' ', 'g'))<12 or
       (select count(*) from regexp_split_to_table(explanation, '[[:space:]]+') as word where word ~ '[[:alnum:]]')<2)) then
      raise exception 'A separate review note of at least 12 characters and two words is required for each balance difference';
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

-- The UI fails closed until this capability is installed.
create or replace function public.shift_review_capability_v3() returns boolean
language sql stable security definer set search_path='' as $$
  select public.app_role()='company_admin' and public.app_company_id() is not null
$$;
revoke all on function public.shift_review_capability_v3() from public;
grant execute on function public.shift_review_capability_v3() to authenticated;
commit;
