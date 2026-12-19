-- Draft: no live data is changed or inferred. Existing transfers remain the
-- financial record; the tables below store responses and reviews only.
create table public.confirmer_initial_balances (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  confirmer_id uuid not null references public.profiles(id), balance_type_id uuid not null,
  amount numeric(20,2) not null check(amount>=0), created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(), unique(company_id,confirmer_id,balance_type_id),
  foreign key(company_id,balance_type_id) references public.balance_types(company_id,id)
);
create table public.transfer_responses (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  funding_id uuid references public.fundings(id), allocation_id uuid references public.allocations(id),
  status text not null check(status in ('confirmed','disputed')), reason text not null default '',
  actor_id uuid not null references public.profiles(id), created_at timestamptz not null default now(),
  check ((funding_id is null) <> (allocation_id is null)), check(status<>'disputed' or length(trim(reason))>0)
);
create table public.transfer_problem_reviews (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  response_id uuid not null unique references public.transfer_responses(id), note text not null check(length(trim(note))>0),
  reviewed_by uuid not null references public.profiles(id), created_at timestamptz not null default now()
);
create index transfer_responses_funding_idx on public.transfer_responses(funding_id,created_at desc,id desc);
create index transfer_responses_allocation_idx on public.transfer_responses(allocation_id,created_at desc,id desc);
create trigger no_initial_change before update or delete on public.confirmer_initial_balances for each row execute function public.reject_financial_mutation();
create trigger no_transfer_response_change before update or delete on public.transfer_responses for each row execute function public.reject_financial_mutation();
create trigger no_transfer_review_change before update or delete on public.transfer_problem_reviews for each row execute function public.reject_financial_mutation();
alter table public.confirmer_initial_balances enable row level security;
alter table public.transfer_responses enable row level security;
alter table public.transfer_problem_reviews enable row level security;
create policy initial_balances_read on public.confirmer_initial_balances for select to authenticated using(company_id=public.app_company_id() and (public.app_role()='company_admin' or confirmer_id=auth.uid()));
create policy transfer_responses_read on public.transfer_responses for select to authenticated using(company_id=public.app_company_id() and ((funding_id is not null and exists(select 1 from public.fundings where id=funding_id)) or (allocation_id is not null and exists(select 1 from public.allocations where id=allocation_id))));
create policy transfer_reviews_read on public.transfer_problem_reviews for select to authenticated using(company_id=public.app_company_id() and exists(select 1 from public.transfer_responses where id=response_id));
grant select on public.confirmer_initial_balances,public.transfer_responses,public.transfer_problem_reviews to authenticated;
create view public.confirmer_initial_balances_app with (security_invoker=true) as select id,company_id,confirmer_id,balance_type_id,amount::text,created_by,created_at from public.confirmer_initial_balances;
grant select on public.confirmer_initial_balances_app to authenticated;

create table public.confirmer_initial_corrections (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  initial_id uuid not null references public.confirmer_initial_balances(id), previous_amount numeric(20,2) not null,
  corrected_amount numeric(20,2) not null check(corrected_amount>=0), reason text not null check(length(trim(reason))>0),
  author_id uuid not null references public.profiles(id), created_at timestamptz not null default now()
);
alter table public.confirmer_initial_corrections enable row level security;
create policy initial_corrections_read on public.confirmer_initial_corrections for select to authenticated using(company_id=public.app_company_id() and exists(select 1 from public.confirmer_initial_balances where id=initial_id));
grant select on public.confirmer_initial_corrections to authenticated;
create trigger no_initial_correction_change before update or delete on public.confirmer_initial_corrections for each row execute function public.reject_financial_mutation();
create view public.confirmer_initial_corrections_app with (security_invoker=true) as select id,company_id,initial_id,previous_amount::text,corrected_amount::text,reason,author_id,created_at from public.confirmer_initial_corrections;
grant select on public.confirmer_initial_corrections_app to authenticated;

create function public.set_confirmer_initial_balance(p_type uuid,p_amount numeric) returns void language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role()<>'confirmer' or not public.app_entitled(company) or p_amount is null or p_amount<0 or p_amount<>round(p_amount,2) or not exists(select 1 from public.balance_types where id=p_type and company_id=company and active) then raise exception 'Invalid initial balance'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || auth.uid()::text || p_type::text,2));
  insert into public.confirmer_initial_balances(company_id,confirmer_id,balance_type_id,amount,created_by) values(company,auth.uid(),p_type,p_amount,auth.uid());
  perform public.device_audit(company,null,auth.uid(),'transfer.initial_balance_set',jsonb_build_object('balance_type_id',p_type,'amount',p_amount::text));
end $$;
revoke all on function public.set_confirmer_initial_balance(uuid,numeric) from public;
grant execute on function public.set_confirmer_initial_balance(uuid,numeric) to authenticated;

create function public.transfer_answer(p_kind text,p_id uuid,p_amount numeric,p_status text,p_reason text default '') returns void language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id(); receiver uuid; sent numeric(20,2); last_response public.transfer_responses%rowtype; affected uuid;
begin
  if p_status not in ('confirmed','disputed') or (p_status='disputed' and length(trim(coalesce(p_reason,'')))=0) or not public.app_entitled(company) then raise exception 'Invalid transfer response'; end if;
  if p_kind='funding' then
    select f.confirmer_id,coalesce((select corrected_amount from public.corrections where target_kind='funding' and target_id=f.id order by created_at desc,id desc limit 1),f.amount) into receiver,sent from public.fundings f where f.id=p_id and f.company_id=company for update;
    if not found or public.app_role()<>'confirmer' or receiver<>auth.uid() then raise exception 'Not allowed'; end if;
    if exists(select 1 from public.receipts where funding_id=p_id) then raise exception 'Transfer already answered'; end if;
    select * into last_response from public.transfer_responses where funding_id=p_id order by created_at desc,id desc limit 1;
  elsif p_kind='allocation' then
    select a.cashier_id,coalesce((select corrected_amount from public.corrections where target_kind='allocation' and target_id=a.id order by created_at desc,id desc limit 1),a.amount) into receiver,sent from public.allocations a where a.id=p_id and a.company_id=company for update;
    if not found or public.app_role()<>'cashier' or receiver<>auth.uid() then raise exception 'Not allowed'; end if;
    if exists(select 1 from public.acknowledgements where allocation_id=p_id) then raise exception 'Transfer already answered'; end if;
    select * into last_response from public.transfer_responses where allocation_id=p_id order by created_at desc,id desc limit 1;
  else raise exception 'Invalid transfer'; end if;
  if sent<>p_amount or p_amount is null then raise exception 'Transfer amount changed; refresh before responding'; end if;
  if last_response.id is not null and (last_response.status='confirmed' or not exists(select 1 from public.transfer_problem_reviews where response_id=last_response.id)) then raise exception 'Transfer already answered'; end if;
  insert into public.transfer_responses(company_id,funding_id,allocation_id,status,reason,actor_id) values(company,case when p_kind='funding' then p_id end,case when p_kind='allocation' then p_id end,p_status,trim(coalesce(p_reason,'')),auth.uid());
  select case when p_kind='funding' then (select created_by from public.fundings where id=p_id) else (select created_by from public.allocations where id=p_id) end into affected;
  perform public.device_audit(company,p_id,affected,'transfer.'||p_status,jsonb_build_object('kind',p_kind,'reason',trim(coalesce(p_reason,''))));
end $$;
revoke all on function public.transfer_answer(text,uuid,numeric,text,text) from public;
grant execute on function public.transfer_answer(text,uuid,numeric,text,text) to authenticated;

create function public.review_transfer_problem(p_response uuid,p_note text) returns void language plpgsql security definer set search_path='' as $$
declare r public.transfer_responses%rowtype; company uuid := public.app_company_id();
begin
  select * into r from public.transfer_responses where id=p_response and company_id=company for update;
  if not found or public.app_role()<>'company_admin' or r.status<>'disputed' or length(trim(coalesce(p_note,'')))=0 or not public.app_entitled(company) then raise exception 'Invalid problem review'; end if;
  insert into public.transfer_problem_reviews(company_id,response_id,note,reviewed_by) values(company,r.id,trim(p_note),auth.uid());
  perform public.device_audit(company,coalesce(r.funding_id,r.allocation_id),r.actor_id,'transfer.problem_reviewed',jsonb_build_object('note',trim(p_note)));
end $$;
revoke all on function public.review_transfer_problem(uuid,text) from public;
grant execute on function public.review_transfer_problem(uuid,text) to authenticated;

-- New confirmations never write another amount-bearing receipt or acknowledgement.
revoke insert on public.receipts,public.acknowledgements from authenticated;

drop function public.confirmer_available();
create function public.confirmer_available() returns table(balance_type_id uuid,initial text,received text,allocated text,available text) language plpgsql security definer set search_path='' as $$
declare company uuid := public.app_company_id();
begin
  if public.app_role()<>'confirmer' then raise exception 'Not allowed'; end if;
  return query select t.id,coalesce(ic.corrected_amount,i.amount)::text,coalesce(r.amount,0)::text,coalesce(a.amount,0)::text,
    case when i.amount is null then null else (coalesce(ic.corrected_amount,i.amount)+coalesce(r.amount,0)-coalesce(a.amount,0))::text end
  from public.balance_types t
  left join public.confirmer_initial_balances i on i.company_id=company and i.confirmer_id=auth.uid() and i.balance_type_id=t.id
  left join lateral (select corrected_amount from public.confirmer_initial_corrections where initial_id=i.id order by created_at desc,id desc limit 1) ic on true
  left join lateral (
    select coalesce((select sum(coalesce(c.corrected_amount,x.amount)) from public.receipts x left join lateral (select corrected_amount from public.corrections where target_kind='receipt' and target_id=x.id order by created_at desc,id desc limit 1) c on true where x.company_id=company and x.created_by=auth.uid() and x.balance_type_id=t.id),0)
      + coalesce((select sum(coalesce(c.corrected_amount,f.amount)) from public.fundings f left join lateral (select corrected_amount from public.corrections where target_kind='funding' and target_id=f.id order by created_at desc,id desc limit 1) c on true where f.company_id=company and f.confirmer_id=auth.uid() and f.balance_type_id=t.id and not exists(select 1 from public.receipts where funding_id=f.id) and (select status from public.transfer_responses where funding_id=f.id order by created_at desc,id desc limit 1)='confirmed'),0) as amount
  ) r on true
  left join lateral (select sum(coalesce(c.corrected_amount,x.amount)) as amount from public.allocations x left join lateral (select corrected_amount from public.corrections where target_kind='allocation' and target_id=x.id order by created_at desc,id desc limit 1) c on true where x.company_id=company and x.created_by=auth.uid() and x.balance_type_id=t.id) a on true
  where t.company_id=company;
end $$;
revoke all on function public.confirmer_available() from public;
grant execute on function public.confirmer_available() to authenticated;

create function public.reserve_confirmer_allocation() returns trigger language plpgsql security definer set search_path='' as $$
declare remaining numeric; baseline text;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.company_id::text || new.created_by::text || new.balance_type_id::text,2));
  select initial,available::numeric into baseline,remaining from public.confirmer_available() where balance_type_id=new.balance_type_id;
  if baseline is null then raise exception 'Set the initial balance first'; end if;
  if remaining < new.amount then raise exception 'Insufficient available balance'; end if;
  return new;
end $$;
create trigger reserve_confirmer_allocation before insert on public.allocations for each row execute function public.reserve_confirmer_allocation();

-- Guard corrections so confirmed amounts do not change underneath a receiver.
-- Unresolved disputes may be corrected by an admin before requesting a new confirmation.
create function public.guard_transfer_correction() returns trigger language plpgsql security definer set search_path='' as $$
declare response public.transfer_responses%rowtype; owner_id uuid; company uuid; type_id uuid; prior numeric; remaining numeric; initial_amount text;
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
  if response.id is not null and (response.status='confirmed' or exists(select 1 from public.transfer_problem_reviews where response_id=response.id) or public.app_role()<>'company_admin') then raise exception 'Confirmed or reviewed transfers cannot be changed'; end if;
  if new.target_kind='allocation' then
    -- Existing reservation cannot be increased past the remaining balance.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company::text || owner_id::text || type_id::text,2));
    select coalesce((select corrected_amount from public.corrections where target_kind='allocation' and target_id=new.target_id order by created_at desc,id desc limit 1),prior) into prior;
    if new.corrected_amount>prior then
      remaining := public.confirmer_balance_for(company,owner_id,type_id);
      if remaining is null or remaining<new.corrected_amount-prior then raise exception 'Insufficient available balance for correction'; end if;
    end if;
  end if;
  return new;
end $$;
create trigger a_guard_transfer_correction before insert on public.corrections for each row execute function public.guard_transfer_correction();

create function public.my_allocation_senders() returns table(allocation_id uuid,sender_name text) language plpgsql security definer set search_path='' as $$
begin
  if public.app_role()<>'cashier' then raise exception 'Not allowed'; end if;
  return query select a.id,p.full_name from public.allocations a join public.profiles p on p.id=a.created_by where a.company_id=public.app_company_id() and a.cashier_id=auth.uid();
end $$;
revoke all on function public.my_allocation_senders() from public;
grant execute on function public.my_allocation_senders() to authenticated;

-- Internal balance calculation for validating admin corrections against reservations.
create function public.confirmer_balance_for(p_company uuid,p_confirmer uuid,p_type uuid) returns numeric language sql stable security definer set search_path='' as $$
  select coalesce((select corrected_amount from public.confirmer_initial_corrections where initial_id=i.id order by created_at desc,id desc limit 1),i.amount)
  + coalesce((select sum(coalesce(c.corrected_amount,r.amount)) from public.receipts r left join lateral (select corrected_amount from public.corrections where target_kind='receipt' and target_id=r.id order by created_at desc,id desc limit 1) c on true where r.company_id=p_company and r.created_by=p_confirmer and r.balance_type_id=p_type),0)
  + coalesce((select sum(coalesce(c.corrected_amount,f.amount)) from public.fundings f left join lateral (select corrected_amount from public.corrections where target_kind='funding' and target_id=f.id order by created_at desc,id desc limit 1) c on true where f.company_id=p_company and f.confirmer_id=p_confirmer and f.balance_type_id=p_type and not exists(select 1 from public.receipts where funding_id=f.id) and (select status from public.transfer_responses where funding_id=f.id order by created_at desc,id desc limit 1)='confirmed'),0)
  - coalesce((select sum(coalesce(c.corrected_amount,a.amount)) from public.allocations a left join lateral (select corrected_amount from public.corrections where target_kind='allocation' and target_id=a.id order by created_at desc,id desc limit 1) c on true where a.company_id=p_company and a.created_by=p_confirmer and a.balance_type_id=p_type),0)
  from public.confirmer_initial_balances i where i.company_id=p_company and i.confirmer_id=p_confirmer and i.balance_type_id=p_type
$$;
revoke all on function public.confirmer_balance_for(uuid,uuid,uuid) from public;

-- Sent time is interpreted in the company time zone; created_at remains the audit time.
alter table public.fundings add column sent_local timestamp without time zone, add column sent_at timestamptz;
alter table public.allocations add column sent_local timestamp without time zone, add column sent_at timestamptz;
create function public.set_transfer_sent_time() returns trigger language plpgsql security definer set search_path='' as $$
declare tz text;
begin
  if new.sent_local is not null then
    select timezone into tz from public.companies where id=new.company_id;
    new.sent_at := new.sent_local at time zone tz;
  else new.sent_at := now(); end if;
  return new;
end $$;
create trigger transfer_funding_sent_time before insert on public.fundings for each row execute function public.set_transfer_sent_time();
create trigger transfer_allocation_sent_time before insert on public.allocations for each row execute function public.set_transfer_sent_time();
create or replace view public.fundings_app with (security_invoker=true) as select id,company_id,confirmer_id,balance_type_id,business_date,amount::text as amount,reference,notes,created_by,created_at,sent_local,sent_at from public.fundings;
create or replace view public.allocations_app with (security_invoker=true) as select id,company_id,cashier_id,balance_type_id,business_date,amount::text as amount,reference,notes,created_by,created_at,device_shift_id,sent_local,sent_at from public.allocations;

-- Permit each participant to see their own transfer activity and the admin to see all company activity.
drop policy audit_read on public.audit_events;
create policy audit_read on public.audit_events for select to authenticated using (
 (company_id=public.app_company_id() and (public.app_role()='company_admin' or (public.app_role() in ('cashier','confirmer') and (actor_id=auth.uid() or affected_actor_id=auth.uid()) and action in ('funding.created','receipt.created','allocation.created','allocation.acknowledged','report.submitted','report.line.recorded','balance.opening.recorded','balance.closing.recorded','record.corrected','device.shift_assigned','device.shift_reassigned','device.opening_submitted','device.shift_reviewed','device.closing_submitted','device.report_submitted','device.report_corrected','transfer.initial_balance_set','transfer.initial_balance_corrected','transfer.confirmed','transfer.disputed','transfer.problem_reviewed'))))
 or (company_id is null and public.app_role()='platform_admin')
);

create function public.open_transfer_problems() returns table(business_date date) language plpgsql security definer set search_path='' as $$
begin
  if public.app_role()<>'company_admin' then raise exception 'Not allowed'; end if;
  return query select coalesce(f.business_date,a.business_date) from public.transfer_responses r
  left join public.fundings f on f.id=r.funding_id
  left join public.allocations a on a.id=r.allocation_id
  where r.company_id=public.app_company_id() and r.status='disputed' and not exists(select 1 from public.transfer_problem_reviews where response_id=r.id)
  order by r.created_at desc limit 1;
end $$;
revoke all on function public.open_transfer_problems() from public;
grant execute on function public.open_transfer_problems() to authenticated;

create function public.correct_confirmer_initial(p_initial uuid,p_amount numeric,p_reason text) returns void language plpgsql security definer set search_path='' as $$
declare initial_record public.confirmer_initial_balances%rowtype; previous numeric; remaining numeric;
begin
  select * into initial_record from public.confirmer_initial_balances where id=p_initial and company_id=public.app_company_id() for update;
  if not found or public.app_role()<>'company_admin' or not public.app_entitled(initial_record.company_id) or p_amount is null or p_amount<0 or p_amount<>round(p_amount,2) or length(trim(coalesce(p_reason,'')))=0 then raise exception 'Invalid correction'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(initial_record.company_id::text || initial_record.confirmer_id::text || initial_record.balance_type_id::text,2));
  select coalesce((select corrected_amount from public.confirmer_initial_corrections where initial_id=initial_record.id order by created_at desc,id desc limit 1),initial_record.amount) into previous;
  if previous=p_amount then raise exception 'Correction must change the amount'; end if;
  remaining := public.confirmer_balance_for(initial_record.company_id,initial_record.confirmer_id,initial_record.balance_type_id);
  if p_amount<previous and remaining<previous-p_amount then raise exception 'Insufficient available balance for correction'; end if;
  insert into public.confirmer_initial_corrections(company_id,initial_id,previous_amount,corrected_amount,reason,author_id) values(initial_record.company_id,initial_record.id,previous,p_amount,trim(p_reason),auth.uid());
  perform public.device_audit(initial_record.company_id,initial_record.id,initial_record.confirmer_id,'transfer.initial_balance_corrected',jsonb_build_object('before',previous::text,'after',p_amount::text,'reason',trim(p_reason)));
end $$;
revoke all on function public.correct_confirmer_initial(uuid,numeric,text) from public;
grant execute on function public.correct_confirmer_initial(uuid,numeric,text) to authenticated;
