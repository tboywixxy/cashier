-- REVIEW ONLY. The SQL Editor normally has no signed-in app user; use the
-- company-admin UI after reviewing these four exact actions. Each UI action
-- invokes the corresponding function once in the authenticated user's context.
-- These statements are not executed by opening this file.
-- QA-TEST-20261218-01 (funding)
select public.set_reconciliation_exclusion('funding', 'adb1603d-6fb5-49fb-82ee-736db1a4c883'::uuid, true, 'QA test; no funds sent');
-- QA-TEST-20261218-01-A (allocation)
select public.set_reconciliation_exclusion('allocation', 'd06ac914-6444-4bf2-b7ee-466d42770f05'::uuid, true, 'QA test; no funds sent');
-- QA-TEST-20261218-02 (funding)
select public.set_reconciliation_exclusion('funding', '18370f2d-8fb7-411c-9c0d-776e5f841b42'::uuid, true, 'QA test; no funds sent');
-- QA-TEST-20261218-02-A (allocation)
select public.set_reconciliation_exclusion('allocation', '7f69950e-4362-449c-a3a1-739f3f63878c'::uuid, true, 'QA test; no funds sent');
