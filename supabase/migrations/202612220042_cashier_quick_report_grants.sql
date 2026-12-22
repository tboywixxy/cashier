-- Grant service_role the table privileges needed for the no-login /cashier quick-report flow.
begin;

grant select on public.devices to service_role;
grant select, insert, update on public.device_shifts to service_role;
grant select, insert, update on public.device_shift_balances to service_role;
grant select, insert on public.staff_daily_money_reports to service_role;

notify pgrst, 'reload schema';
commit;
