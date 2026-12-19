-- Retain identities referenced by immutable financial history. Supabase Auth
-- deletion is completed by the server with deleteUser(id, true), never by SQL.
begin;

alter table public.profiles add column deleted_at timestamptz,
  add column auth_deleted_at timestamptz;
alter table public.profiles add constraint deleted_profile_inactive check (deleted_at is null or not active),
  add constraint auth_deletion_requires_request check (auth_deleted_at is null or deleted_at is not null);
alter table public.companies add column deleted_at timestamptz;

create table public.account_deletion_requests (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('staff','company')),
  target_id uuid not null,
  company_id uuid not null references public.companies(id),
  requested_by uuid not null references public.profiles(id),
  target_ids uuid[] not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique(kind,target_id)
);
alter table public.account_deletion_requests enable row level security;
-- Requests are exposed only through the scoped functions below.
revoke all on public.account_deletion_requests from anon, authenticated;

create function public.app_account_enabled() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.profiles p
    left join public.companies c on c.id=p.company_id
    where p.id=auth.uid() and p.active and p.deleted_at is null
      and (p.role='platform_admin' or (c.id is not null and c.deleted_at is null)))
$$;
revoke all on function public.app_account_enabled() from public;
grant execute on function public.app_account_enabled() to authenticated, service_role;

-- Fail closed for outstanding JWTs, including SECURITY DEFINER RPCs. Returning
-- a non-null empty role also prevents SQL NULL comparisons from allowing access.
create or replace function public.app_role() returns text
language plpgsql stable security definer set search_path='' as $$
begin
  if exists(select 1 from public.profiles p left join public.companies c on c.id=p.company_id
    where p.id=auth.uid() and (p.deleted_at is not null or c.deleted_at is not null)) then
    raise exception 'This account has been deleted' using errcode='42501';
  end if;
  return coalesce((select role from public.profiles where id=auth.uid() and active), '');
end $$;
create or replace function public.app_company_id() returns uuid
language plpgsql stable security definer set search_path='' as $$
begin
  perform public.app_role();
  return (select company_id from public.profiles where id=auth.uid() and active and deleted_at is null);
end $$;
create or replace function public.app_entitled(p_company_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.companies where id=p_company_id and deleted_at is null
    and subscription_status in ('trial','active')
    and (subscription_starts_on is null or subscription_starts_on <= (now() at time zone timezone)::date)
    and (subscription_ends_on is null or subscription_ends_on >= (now() at time zone timezone)::date))
$$;

create function public.guard_deleted_identity() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='companies' then
    if old.deleted_at is not null and new is distinct from old then
      raise exception 'A deleted company cannot be changed';
    end if;
  else
    if tg_op='UPDATE' and old.deleted_at is not null and
      (new.active or new.deleted_at is distinct from old.deleted_at
        or new.company_id is distinct from old.company_id or new.role<>old.role or new.id<>old.id) then
      raise exception 'A deleted account cannot be restored or reassigned';
    end if;
    -- Serialize invitations/profile changes with company deletion. A profile
    -- insertion that loses this lock race is rejected and its invite is cleaned up.
    if new.company_id is not null then
      perform 1 from public.companies where id=new.company_id for key share;
      if exists(select 1 from public.companies where id=new.company_id and deleted_at is not null)
        and (tg_op='INSERT' or new.active or new.deleted_at is null) then
        raise exception 'This company has been deleted';
      end if;
    end if;
  end if;
  return new;
end $$;
create trigger guard_deleted_profile before insert or update on public.profiles
  for each row execute function public.guard_deleted_identity();
create trigger guard_deleted_company before update on public.companies
  for each row execute function public.guard_deleted_identity();

-- RLS covers direct REST/view reads and writes, even while a JWT has not expired.
-- The trigger additionally covers writes made inside existing definer RPCs.
create function public.guard_deleted_actor() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is not null and not public.app_account_enabled() then
    raise exception 'This account is not active' using errcode='42501';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
do $$ declare item record; begin
  for item in select c.relname from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind='r' and c.relrowsecurity
  loop
    execute format('create policy account_must_be_enabled on public.%I as restrictive for all to authenticated using ((select public.app_account_enabled())) with check ((select public.app_account_enabled()))',item.relname);
    execute format('create trigger account_must_be_enabled before insert or update or delete on public.%I for each row execute function public.guard_deleted_actor()',item.relname);
  end loop;
end $$;

create function public.preview_account_deletion(p_kind text,p_target uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare company uuid; label text; confirmation text; ids uuid[]; job public.account_deletion_requests%rowtype;
begin
  if not public.app_account_enabled() then raise exception 'Not allowed' using errcode='42501'; end if;
  if p_kind='staff' and public.app_role()='company_admin' then
    select company_id,full_name,email into company,label,confirmation from public.profiles
      where id=p_target and id<>auth.uid() and company_id=public.app_company_id() and role in ('cashier','confirmer');
    ids:=array[p_target];
  elsif p_kind='company' and public.app_role()='platform_admin' then
    select id,name,name into company,label,confirmation from public.companies where id=p_target;
    select coalesce(array_agg(id order by id),array[]::uuid[]) into ids from public.profiles
      where company_id=company and auth_deleted_at is null;
  else
    raise exception 'Not allowed' using errcode='42501';
  end if;
  if company is null then raise exception 'Account or company not found' using errcode='42501'; end if;
  select * into job from public.account_deletion_requests where kind=p_kind and target_id=p_target;
  if found then ids:=job.target_ids; end if;
  return jsonb_build_object('kind',p_kind,'target_id',p_target,'label',label,'confirmation',confirmation,
    'company_id',company,'request_id',job.id,'completed',job.completed_at is not null,'target_ids',to_jsonb(ids),
    'members',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'full_name',full_name,'email',email,'role',role,
      'completed',auth_deleted_at is not null) order by role,full_name,id),'[]'::jsonb)
      from public.profiles where id=any(ids)));
end $$;

create function public.request_account_deletion(p_kind text,p_target uuid,p_confirmation text,p_expected_ids uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare preview jsonb; company uuid; ids uuid[]; job public.account_deletion_requests%rowtype;
begin
  preview:=public.preview_account_deletion(p_kind,p_target);
  company:=(preview->>'company_id')::uuid;
  perform 1 from public.companies where id=company for update;
  perform 1 from public.profiles where company_id=company or id=auth.uid() order by id for update;
  -- Revalidate authorization and membership after all locks have been acquired.
  preview:=public.preview_account_deletion(p_kind,p_target);
  select coalesce(array_agg(value::uuid order by value::uuid),array[]::uuid[]) into ids
    from jsonb_array_elements_text(preview->'target_ids');
  if p_confirmation is distinct from preview->>'confirmation' then
    raise exception 'The confirmation does not match. Review the details and try again.';
  end if;
  if p_expected_ids is null or ids is distinct from (select coalesce(array_agg(x order by x),array[]::uuid[]) from unnest(p_expected_ids) x) then
    raise exception 'The team has changed. Refresh this page and review the accounts again.';
  end if;
  select * into job from public.account_deletion_requests where kind=p_kind and target_id=p_target;
  if not found then
    insert into public.account_deletion_requests(kind,target_id,company_id,requested_by,target_ids)
      values(p_kind,p_target,company,auth.uid(),ids) returning * into job;
    update public.profiles set active=false,deleted_at=coalesce(deleted_at,now()) where id=any(ids);
    if p_kind='company' then update public.companies set deleted_at=now() where id=company; end if;
    insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
      values(case when p_kind='company' then null else company end,auth.uid(),
        case when p_kind='staff' then p_target else null end,p_kind||'.deletion_requested',p_target,
        jsonb_build_object('name',preview->>'label','affected_name',preview->>'label',
          'actor_name',(select full_name from public.profiles where id=auth.uid()),'account_count',cardinality(ids)));
  end if;
  return jsonb_build_object('id',job.id,'completed',job.completed_at is not null,
    'user_ids',(select coalesce(jsonb_agg(id order by id),'[]'::jsonb) from public.profiles where id=any(job.target_ids) and auth_deleted_at is null));
end $$;

-- Only the trusted server can certify that Supabase Auth deletion succeeded.
create function public.complete_account_deletion(p_request uuid,p_user uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare job public.account_deletion_requests%rowtype;
begin
  select * into job from public.account_deletion_requests where id=p_request for update;
  if not found then raise exception 'Deletion request not found'; end if;
  if p_user is not null then
    if not (p_user=any(job.target_ids)) then raise exception 'Account is outside this deletion request'; end if;
    update public.profiles set auth_deleted_at=coalesce(auth_deleted_at,now())
      where id=p_user and deleted_at is not null and not active;
    if not found then raise exception 'Account deletion was not requested'; end if;
  end if;
  if job.completed_at is null and not exists(select 1 from public.profiles where id=any(job.target_ids) and auth_deleted_at is null) then
    update public.account_deletion_requests set completed_at=now() where id=job.id;
    insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
      values(case when job.kind='company' then null else job.company_id end,job.requested_by,
        case when job.kind='staff' then job.target_id else null end,job.kind||'.deleted',job.target_id,
        jsonb_build_object('actor_name',(select full_name from public.profiles where id=job.requested_by),
          'name',case when job.kind='company' then (select name from public.companies where id=job.target_id)
            else (select full_name from public.profiles where id=job.target_id) end,
          'account_count',cardinality(job.target_ids)));
    return true;
  end if;
  return job.completed_at is not null;
end $$;

-- Capability and metadata in one call; old app versions can keep their existing
-- queries while completed deletions disappear from account management screens.
create function public.account_deletion_state() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if public.app_role() not in ('company_admin','platform_admin') then raise exception 'Not allowed' using errcode='42501'; end if;
  return jsonb_build_object('staff',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'completed',auth_deleted_at is not null)),'[]'::jsonb)
    from public.profiles where deleted_at is not null and (public.app_role()='platform_admin' or company_id=public.app_company_id())),
    'companies',(select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'completed',r.completed_at is not null)),'[]'::jsonb)
      from public.companies c join public.account_deletion_requests r on r.target_id=c.id and r.kind='company'
      where c.deleted_at is not null and public.app_role()='platform_admin'));
end $$;

revoke all on function public.guard_deleted_identity(),public.guard_deleted_actor(),
  public.preview_account_deletion(text,uuid),public.request_account_deletion(text,uuid,text,uuid[]),
  public.complete_account_deletion(uuid,uuid),public.account_deletion_state() from public;
grant execute on function public.preview_account_deletion(text,uuid),
  public.request_account_deletion(text,uuid,text,uuid[]),public.account_deletion_state() to authenticated;
grant execute on function public.complete_account_deletion(uuid,uuid) to service_role;
notify pgrst, 'reload schema';
commit;
