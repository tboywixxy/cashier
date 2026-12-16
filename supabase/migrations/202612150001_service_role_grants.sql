-- Server-only actions use the service-role key for company creation and
-- staff management. New projects may not grant it table privileges by default.
-- These grants do not give the authenticated or anon API roles write access.
grant select, insert, update, delete on
  public.companies,
  public.profiles,
  public.subscription_events,
  public.balance_types,
  public.audit_events
to service_role;
