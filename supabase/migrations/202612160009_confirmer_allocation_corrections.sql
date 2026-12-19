-- The sending confirmer may correct an allocation while the cashier's problem is unresolved.
-- Keep confirmations and reviewed problems immutable, and preserve the balance reservation.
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
    response.status='confirmed'
    or exists(select 1 from public.transfer_problem_reviews where response_id=response.id)
    or (public.app_role()<>'company_admin' and not (new.target_kind='allocation' and public.app_role()='confirmer' and owner_id=auth.uid() and response.status='disputed'))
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

-- Resolve a reported allocation in one transaction. A delivery problem can be
-- resolved with the original amount; only changed amounts create a correction.
create function public.resolve_allocation_problem(p_response uuid,p_amount numeric,p_note text) returns void language plpgsql security definer set search_path='' as $$
declare r public.transfer_responses%rowtype; allocation_record public.allocations%rowtype; current_amount numeric;
begin
  select * into r from public.transfer_responses where id=p_response for update;
  if not found or r.allocation_id is null or r.status<>'disputed' or public.app_role()<>'confirmer' then raise exception 'Invalid problem resolution'; end if;
  select * into allocation_record from public.allocations where id=r.allocation_id and company_id=public.app_company_id() and created_by=auth.uid() for update;
  if not found or not public.app_entitled(allocation_record.company_id)
    or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2)
    or length(trim(coalesce(p_note,'')))=0 or length(trim(p_note))>500
    or exists(select 1 from public.transfer_problem_reviews where response_id=r.id)
    or r.id<>(select id from public.transfer_responses where allocation_id=r.allocation_id order by created_at desc,id desc limit 1)
  then raise exception 'Invalid problem resolution'; end if;
  select coalesce((select corrected_amount from public.corrections where target_kind='allocation' and target_id=allocation_record.id order by created_at desc,id desc limit 1),allocation_record.amount) into current_amount;
  if p_amount<>current_amount then
    insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id)
    values(allocation_record.company_id,'allocation',allocation_record.id,0,p_amount,trim(p_note),auth.uid());
  end if;
  perform public.review_transfer_problem(r.id,p_note);
end $$;
revoke all on function public.resolve_allocation_problem(uuid,numeric,text) from public;
grant execute on function public.resolve_allocation_problem(uuid,numeric,text) to authenticated;

-- A confirmer can also resolve a cashier's problem without changing the amount.
-- The append-only review remains visible to the admin and permits a fresh cashier response.
create or replace function public.review_transfer_problem(p_response uuid,p_note text) returns void language plpgsql security definer set search_path='' as $$
declare r public.transfer_responses%rowtype; company uuid := public.app_company_id(); reviewer_role text := public.app_role();
begin
  select * into r from public.transfer_responses where id=p_response and company_id=company for update;
  if not found or r.status<>'disputed' or length(trim(coalesce(p_note,'')))=0 or length(trim(p_note))>500 or not public.app_entitled(company) then raise exception 'Invalid problem review'; end if;
  if reviewer_role<>'company_admin' and not (
    reviewer_role='confirmer' and r.allocation_id is not null
    and exists(select 1 from public.allocations where id=r.allocation_id and company_id=company and created_by=auth.uid())
  ) then raise exception 'Invalid problem review'; end if;
  if r.allocation_id is not null and r.id<>(select id from public.transfer_responses where allocation_id=r.allocation_id order by created_at desc,id desc limit 1) then raise exception 'Invalid problem review'; end if;
  if exists(select 1 from public.transfer_problem_reviews where response_id=r.id) then raise exception 'Invalid problem review'; end if;
  insert into public.transfer_problem_reviews(company_id,response_id,note,reviewed_by) values(company,r.id,trim(p_note),auth.uid());
  perform public.device_audit(company,coalesce(r.funding_id,r.allocation_id),r.actor_id,'transfer.problem_reviewed',jsonb_build_object('note',trim(p_note)));
end $$;
