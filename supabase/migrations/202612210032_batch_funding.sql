-- One admin submission records all filled confirmer/money-type cells atomically.
create table public.funding_batch_requests (
  company_id uuid not null references public.companies(id),
  actor_id uuid not null,
  request_id uuid not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  primary key (actor_id, request_id)
);
alter table public.funding_batch_requests enable row level security;
revoke all on public.funding_batch_requests from public, anon, authenticated;

create function public.record_simple_funding_batch(p_request uuid, p_date date, p_period text, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare company uuid := public.app_company_id(); actor uuid := auth.uid();
  payload jsonb; previous jsonb; item jsonb; ordinal bigint; recorded integer := 0;
begin
  if public.app_role() <> 'company_admin' or company is null or actor is null or p_request is null or p_date is null
    or p_period not in ('morning', 'night') or not public.app_entitled(company)
    or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) < 1 or jsonb_array_length(p_rows) > 200 then
    raise exception 'Invalid funding batch';
  end if;
  payload := jsonb_build_object('date', p_date, 'period', p_period, 'rows', p_rows);
  insert into public.funding_batch_requests(company_id, actor_id, request_id, payload)
    values(company, actor, p_request, payload) on conflict do nothing;
  select b.payload into previous from public.funding_batch_requests b
    where b.actor_id = actor and b.request_id = p_request and b.company_id = company for update;
  if previous is distinct from payload then raise exception 'This submission was already used with different details'; end if;
  for item, ordinal in select value, ordinality from jsonb_array_elements(p_rows) with ordinality loop
    perform public.record_simple_funding(
      pg_catalog.md5(p_request::text || ':' || ordinal::text)::uuid,
      (item->>'confirmer_id')::uuid,
      p_date,
      (item->>'balance_type_id')::uuid,
      (item->>'amount')::numeric,
      null, null, p_period
    );
    recorded := recorded + 1;
  end loop;
  return recorded;
end $$;
revoke all on function public.record_simple_funding_batch(uuid, date, text, jsonb) from public, anon;
grant execute on function public.record_simple_funding_batch(uuid, date, text, jsonb) to authenticated;
