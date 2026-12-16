-- Public logos are written by the server after a company-admin role check.
alter table public.companies add column logo_path text;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('company-logos','company-logos',true,900000,array['image/png','image/jpeg','image/webp'])
on conflict (id) do nothing;

create function public.set_company_logo(p_logo_path text) returns void
language plpgsql security definer set search_path = '' as $$
declare company_id uuid;
begin
  company_id := public.app_company_id();
  if public.app_role() <> 'company_admin' or company_id is null then
    raise exception 'Only a company admin can change the logo';
  end if;
  if p_logo_path is null or p_logo_path !~ ('^' || company_id::text || '/[0-9a-f-]+\.(png|jpg|webp)$') then
    raise exception 'Invalid company logo path';
  end if;
  update public.companies set logo_path = p_logo_path where id = company_id;
  insert into public.audit_events(company_id,actor_id,action,subject_id,details)
    values(company_id,auth.uid(),'company.logo.updated',company_id,
      jsonb_build_object('actor_name',(select full_name from public.profiles where id=auth.uid())));
end $$;
revoke all on function public.set_company_logo(text) from public;
grant execute on function public.set_company_logo(text) to authenticated;
