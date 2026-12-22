-- Grant service_role table privileges needed for the no-login /confirmer quick-report flow.
begin;

grant select, insert on public.allocations to service_role;
grant select, insert on public.transfer_responses to service_role;
grant select, insert on public.corrections to service_role;

notify pgrst, 'reload schema';
commit;
