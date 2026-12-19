-- DRAFT ONLY. Do not deploy or classify production data until all operational
-- ledgers, reports, and handover safeguards use this classification atomically.
-- This file is deliberately outside migrations and is not a complete isolation fix.
begin;
create table public.qa_record_classifications (
  company_id uuid not null references public.companies(id),
  target_kind text not null check (target_kind in ('funding','allocation','shift')),
  target_id uuid not null,
  reason text not null check (length(btrim(reason)) between 1 and 500),
  actor_id uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  primary key (company_id,target_kind,target_id)
);
alter table public.qa_record_classifications enable row level security;
create policy qa_classification_admin_read on public.qa_record_classifications for select to authenticated
  using (company_id=public.app_company_id() and public.app_role()='company_admin' and public.app_account_enabled());
revoke all on public.qa_record_classifications from public,anon,authenticated;
grant select on public.qa_record_classifications to authenticated;
create trigger qa_classification_immutable before update or delete on public.qa_record_classifications
  for each row execute function public.reject_financial_mutation();

-- Only the owning active company admin may classify an existing company record.
-- This records classification and audit history; it does not change balances.
create function public.draft_classify_qa_record(p_kind text,p_id uuid,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid();
begin
  if company is null or actor is null or public.app_role()<>'company_admin'
    or not public.app_account_enabled() or not public.app_entitled(company)
    or length(btrim(coalesce(p_reason,''))) not between 1 and 500 then
    raise exception 'An active company admin and an explanation are required';
  end if;
  if p_kind='funding' then
    perform 1 from public.fundings where company_id=company and id=p_id for update;
  elsif p_kind='allocation' then
    perform 1 from public.allocations where company_id=company and id=p_id for update;
  elsif p_kind='shift' then
    perform 1 from public.device_shifts where company_id=company and id=p_id for update;
  else raise exception 'Invalid record type'; end if;
  if not found then raise exception 'Record not found'; end if;
  insert into public.qa_record_classifications(company_id,target_kind,target_id,reason,actor_id)
    values(company,p_kind,p_id,btrim(p_reason),actor);
  perform public.device_audit(company,p_id,actor,'qa.classified',
    jsonb_build_object('kind',p_kind,'reason',btrim(p_reason)));
end $$;
revoke all on function public.draft_classify_qa_record(text,uuid,text) from public,anon,authenticated;
-- Test harness grants execution in the isolated database only. No production grant.
commit;
