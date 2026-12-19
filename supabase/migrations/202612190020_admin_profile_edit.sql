-- Admins may edit only the display name on their own active profile.
begin;

create function public.update_admin_profile(p_full_name text) returns void
language plpgsql security definer set search_path='' as $$
declare previous_name text; next_name text := btrim(p_full_name);
begin
  if not public.app_account_enabled() or public.app_role() not in ('company_admin','platform_admin') then
    raise exception 'Not allowed' using errcode='42501';
  end if;
  if next_name is null or length(next_name) < 2 or length(next_name) > 120 then
    raise exception 'Full name must be between 2 and 120 characters';
  end if;
  select full_name into previous_name from public.profiles
    where id=auth.uid() and active and deleted_at is null for update;
  if not found then raise exception 'Not allowed' using errcode='42501'; end if;
  if previous_name is distinct from next_name then
    update public.profiles set full_name=next_name where id=auth.uid();
    insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
      select company_id,id,id,'admin.profile_updated',id,
        jsonb_build_object('actor_name',next_name,'previous_name',previous_name,'name',next_name)
      from public.profiles where id=auth.uid();
  end if;
end $$;

revoke all on function public.update_admin_profile(text) from public;
grant execute on function public.update_admin_profile(text) to authenticated;
notify pgrst, 'reload schema';
commit;
