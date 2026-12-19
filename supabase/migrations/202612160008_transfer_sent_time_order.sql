-- A manually entered sent time must not be later than the actual recording time.
-- Keep existing records intact; their original entries remain available for review.
create or replace function public.set_transfer_sent_time() returns trigger language plpgsql security definer set search_path='' as $$
declare tz text;
begin
  if new.sent_local is not null then
    select timezone into tz from public.companies where id=new.company_id;
    new.sent_at := new.sent_local at time zone tz;
    if new.sent_at > now() then
      raise exception 'Sent date and time cannot be in the future';
    end if;
  else
    new.sent_at := now();
  end if;
  return new;
end $$;

-- This also protects transfers entered before this validation was installed.
create or replace function public.transfer_answer(p_kind text,p_id uuid,p_amount numeric,p_status text,p_reason text default '') returns void language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id(); receiver uuid; sent numeric(20,2); sent_time timestamptz; last_response public.transfer_responses%rowtype; affected uuid;
begin
  if p_status not in ('confirmed','disputed') or (p_status='disputed' and length(trim(coalesce(p_reason,'')))=0) or not public.app_entitled(company) then raise exception 'Invalid transfer response'; end if;
  if p_kind='funding' then
    select f.confirmer_id,f.sent_at,coalesce((select corrected_amount from public.corrections where target_kind='funding' and target_id=f.id order by created_at desc,id desc limit 1),f.amount) into receiver,sent_time,sent from public.fundings f where f.id=p_id and f.company_id=company for update;
    if not found or public.app_role()<>'confirmer' or receiver<>auth.uid() then raise exception 'Not allowed'; end if;
    if exists(select 1 from public.receipts where funding_id=p_id) then raise exception 'Transfer already answered'; end if;
    select * into last_response from public.transfer_responses where funding_id=p_id order by created_at desc,id desc limit 1;
  elsif p_kind='allocation' then
    select a.cashier_id,a.sent_at,coalesce((select corrected_amount from public.corrections where target_kind='allocation' and target_id=a.id order by created_at desc,id desc limit 1),a.amount) into receiver,sent_time,sent from public.allocations a where a.id=p_id and a.company_id=company for update;
    if not found or public.app_role()<>'cashier' or receiver<>auth.uid() then raise exception 'Not allowed'; end if;
    if exists(select 1 from public.acknowledgements where allocation_id=p_id) then raise exception 'Transfer already answered'; end if;
    select * into last_response from public.transfer_responses where allocation_id=p_id order by created_at desc,id desc limit 1;
  else raise exception 'Invalid transfer'; end if;
  if sent_time > now() then raise exception 'Recorded sent time is in the future; ask the sender to verify it'; end if;
  if sent<>p_amount or p_amount is null then raise exception 'Transfer amount changed; refresh before responding'; end if;
  if last_response.id is not null and (last_response.status='confirmed' or not exists(select 1 from public.transfer_problem_reviews where response_id=last_response.id)) then raise exception 'Transfer already answered'; end if;
  insert into public.transfer_responses(company_id,funding_id,allocation_id,status,reason,actor_id) values(company,case when p_kind='funding' then p_id end,case when p_kind='allocation' then p_id end,p_status,trim(coalesce(p_reason,'')),auth.uid());
  select case when p_kind='funding' then (select created_by from public.fundings where id=p_id) else (select created_by from public.allocations where id=p_id) end into affected;
  perform public.device_audit(company,p_id,affected,'transfer.'||p_status,jsonb_build_object('kind',p_kind,'reason',trim(coalesce(p_reason,''))));
end $$;
