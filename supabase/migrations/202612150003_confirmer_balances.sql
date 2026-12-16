-- Opening and closing balances belong to a confirmer's business date and shift.
create table public.balance_snapshots (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  confirmer_id uuid not null references public.profiles(id),
  business_date date not null,
  period text not null check (period in ('morning','night')),
  kind text not null check (kind in ('opening','closing')),
  balance_type_id uuid not null,
  amount numeric(20,2) not null check (amount >= 0),
  notes text not null default '',
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  unique(company_id,confirmer_id,business_date,period,kind,balance_type_id),
  foreign key(company_id,balance_type_id) references public.balance_types(company_id,id)
);
create index balance_snapshots_company_date_idx on public.balance_snapshots(company_id,business_date desc);
create index balance_snapshots_confirmer_date_idx on public.balance_snapshots(confirmer_id,business_date desc);

create function public.validate_balance_snapshot() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select 1 from public.profiles p where p.id = new.confirmer_id
    and p.company_id = new.company_id and p.role = 'confirmer' and p.active)
    or not exists(select 1 from public.balance_types t where t.id = new.balance_type_id
    and t.company_id = new.company_id and t.active) then
    raise exception 'Invalid confirmer balance';
  end if;
  new.created_at := now();
  return new;
end $$;
create trigger validate_balance_snapshot_insert before insert on public.balance_snapshots
  for each row execute function public.validate_balance_snapshot();
create trigger no_balance_snapshot_change before update or delete on public.balance_snapshots
  for each row execute function public.reject_financial_mutation();

alter table public.balance_snapshots enable row level security;
create policy balance_snapshot_read on public.balance_snapshots for select to authenticated using (
  company_id = public.app_company_id() and
  (public.app_role() = 'company_admin' or confirmer_id = auth.uid())
);
create policy balance_snapshot_insert on public.balance_snapshots for insert to authenticated with check (
  company_id = public.app_company_id() and public.app_role() = 'confirmer'
  and confirmer_id = auth.uid() and created_by = auth.uid() and public.app_entitled(company_id)
);
grant select, insert on public.balance_snapshots to authenticated;

create view public.balance_snapshots_app with (security_invoker = true) as
  select id,company_id,confirmer_id,business_date,period,kind,balance_type_id,
    amount::text as amount,notes,created_by,created_at from public.balance_snapshots;
grant select on public.balance_snapshots_app to authenticated;

-- Preserve the immutable correction model for these amounts too.
alter table public.corrections drop constraint corrections_target_kind_check;
alter table public.corrections add constraint corrections_target_kind_check
  check (target_kind in ('funding','receipt','allocation','report_line','balance_snapshot'));

create or replace function public.validate_correction() returns trigger
language plpgsql security definer set search_path = '' as $$
declare target_company uuid; owner_id uuid; base_amount numeric(20,2); last_amount numeric(20,2); actor_role text;
begin
  actor_role := public.app_role();
  if new.target_kind = 'funding' then
    select company_id, created_by, amount into target_company, owner_id, base_amount from public.fundings where id = new.target_id;
  elsif new.target_kind = 'receipt' then
    select company_id, created_by, amount into target_company, owner_id, base_amount from public.receipts where id = new.target_id;
  elsif new.target_kind = 'allocation' then
    select company_id, created_by, amount into target_company, owner_id, base_amount from public.allocations where id = new.target_id;
  elsif new.target_kind = 'report_line' then
    select l.company_id, r.cashier_id, l.amount into target_company, owner_id, base_amount
      from public.report_lines l join public.daily_reports r on r.id = l.report_id where l.id = new.target_id;
  elsif new.target_kind = 'balance_snapshot' then
    select company_id, confirmer_id, amount into target_company, owner_id, base_amount
      from public.balance_snapshots where id = new.target_id;
  end if;
  if target_company is null or target_company is distinct from new.company_id or new.author_id is distinct from auth.uid() then raise exception 'Invalid correction target'; end if;
  if actor_role <> 'company_admin' and not (owner_id = auth.uid() and actor_role in ('confirmer','cashier')) then raise exception 'Not allowed to correct this entry'; end if;
  select corrected_amount into last_amount from public.corrections where target_kind = new.target_kind and target_id = new.target_id order by created_at desc, id desc limit 1;
  new.original_amount := coalesce(last_amount, base_amount);
  if new.original_amount = new.corrected_amount then raise exception 'Correction must change the amount'; end if;
  new.created_at := now();
  return new;
end $$;

create or replace function public.can_view_correction(p_kind text, p_id uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.app_role() = 'company_admin' then return true; end if;
  if p_kind = 'funding' then return exists(select 1 from public.fundings where id=p_id and confirmer_id=auth.uid()); end if;
  if p_kind = 'receipt' then return exists(select 1 from public.receipts where id=p_id and created_by=auth.uid()); end if;
  if p_kind = 'allocation' then return exists(select 1 from public.allocations where id=p_id and (cashier_id=auth.uid() or created_by=auth.uid())); end if;
  if p_kind = 'report_line' then return exists(select 1 from public.report_lines l join public.daily_reports r on r.id=l.report_id where l.id=p_id and r.cashier_id=auth.uid()); end if;
  if p_kind = 'balance_snapshot' then return exists(select 1 from public.balance_snapshots where id=p_id and confirmer_id=auth.uid()); end if;
  return false;
end $$;

create function public.record_balance_snapshot_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare editor_name text; confirmer_name text;
begin
  select full_name into editor_name from public.profiles where id = auth.uid();
  select full_name into confirmer_name from public.profiles where id = new.confirmer_id;
  insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
    values(new.company_id,auth.uid(),new.confirmer_id,'balance.' || new.kind || '.recorded',new.id,
      jsonb_build_object('actor_name',editor_name,'affected_name',confirmer_name,
        'amount',new.amount::text,'balance_type_id',new.balance_type_id,
        'business_date',new.business_date,'period',new.period,'notes',new.notes));
  return new;
end $$;
create trigger audit_balance_snapshot after insert on public.balance_snapshots
  for each row execute function public.record_balance_snapshot_activity();

-- Replace only the correction audit trigger to include snapshot ownership.
drop trigger audit_correction on public.corrections;
create function public.record_correction_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare affected uuid; related_date date; related_period text; affected_name text; editor_name text;
begin
  if new.target_kind = 'report_line' then
    select r.cashier_id,r.business_date,r.period into affected,related_date,related_period
      from public.report_lines l join public.daily_reports r on r.id=l.report_id where l.id=new.target_id;
  elsif new.target_kind = 'allocation' then
    select cashier_id,business_date into affected,related_date from public.allocations where id=new.target_id;
  elsif new.target_kind = 'funding' then
    select confirmer_id,business_date into affected,related_date from public.fundings where id=new.target_id;
  elsif new.target_kind = 'receipt' then
    select created_by,business_date into affected,related_date from public.receipts where id=new.target_id;
  elsif new.target_kind = 'balance_snapshot' then
    select confirmer_id,business_date,period into affected,related_date,related_period
      from public.balance_snapshots where id=new.target_id;
  end if;
  select full_name into editor_name from public.profiles where id=auth.uid();
  select full_name into affected_name from public.profiles where id=affected;
  insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
    values(new.company_id,auth.uid(),affected,'record.corrected',new.id,
      jsonb_strip_nulls(jsonb_build_object('actor_name',editor_name,'affected_name',affected_name,
        'target_kind',new.target_kind,'target_id',new.target_id,
        'before',new.original_amount::text,'after',new.corrected_amount::text,
        'reason',new.reason,'business_date',related_date,'period',related_period)));
  return new;
end $$;
create trigger audit_correction after insert on public.corrections
  for each row execute function public.record_correction_activity();

revoke all on function public.validate_balance_snapshot(), public.record_balance_snapshot_activity(), public.record_correction_activity() from public;
