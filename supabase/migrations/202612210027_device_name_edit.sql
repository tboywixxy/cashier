-- The server action verifies company-admin role and scopes by company_id.
-- Browser roles keep their existing read-only access to devices.
grant select (id, company_id), update (name) on public.devices to service_role;
