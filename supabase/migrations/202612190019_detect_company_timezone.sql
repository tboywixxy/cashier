-- Set the company business timezone once from its first admin's browser.
alter table public.companies add column timezone_detected_at timestamptz;

create function public.detect_company_timezone(p_timezone text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if public.app_role() <> 'company_admin' or
    not exists (select 1 from pg_catalog.pg_timezone_names where name=p_timezone) then
    raise exception 'Invalid timezone or role' using errcode='42501';
  end if;
  update public.companies
    set timezone=p_timezone, timezone_detected_at=now()
    where id=public.app_company_id() and timezone_detected_at is null and deleted_at is null;
end $$;
revoke all on function public.detect_company_timezone(text) from public;
grant execute on function public.detect_company_timezone(text) to authenticated;
notify pgrst, 'reload schema';
