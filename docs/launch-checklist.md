# Production launch checklist — not yet approved for launch

The owner reports that existing operational records are test data. Preserve the current workspace and its audit history. Do not delete, reset, copy or reclassify those records. Use a separately provisioned production Supabase project for real operations; this also separates Auth accounts and future test data from live operations. Provisioning, changing Netlify settings, applying migrations and sending invitations require the owner's approval. None has been performed by this checklist.

## Build and database

1. Freeze the exact application commit after review. Confirm the production site, branch and target Supabase project; this environment could not verify the currently deployed Netlify commit. Build and test the same commit locally and in an isolated Supabase project.
2. In a new production project, apply every file under `supabase/migrations` in lexicographic filename order, from `202612140001_initial.sql` through `202612190021_dated_allocation_idempotency.sql`. Do not execute `supabase/drafts`, demo seeds, `deploy_device_transfer.sql`, or QA-exclusion scripts. Check every migration succeeds and record the applied history. If using an existing project, reconcile its actual schema and migration history first and apply only confirmed missing migrations; SQL Editor executions may not appear in the CLI history. Do not blindly replay migrations.
3. Migration 021 and the matching application must be deployed as a coordinated change. Once 021 is active, older clients cannot create allocations; the updated allocation screen fails closed without 021. Schedule a write freeze, preserve a verified backup and keep access limited until the matching app is live and checked.
4. Configure production Netlify build/function secrets for the new production project: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and server-only `SUPABASE_SERVICE_ROLE_KEY`. Configure `NEXT_PUBLIC_APP_URL` and `APP_URL` to the verified actual production origin. Never expose the service-role key to the browser. Public variables are embedded at build time; rebuild after changes. A dedicated production domain may be needed if the old test app must remain accessible: keep the test Netlify site and its Supabase project separate.
5. Verify Supabase Auth Site URL and exact `/auth/confirm` redirect for that same production origin, configure real SMTP and verify actual invitation and password-recovery delivery. Do not assume example project identifiers or domains in older documents are correct for the new project.
6. Confirm the deployed Netlify build's commit and environment match the approved release. No deployment has been made or verified from this workspace.

## Accounts and onboarding

- Set up a platform administrator by the documented bootstrap process. Use distinct staff email accounts; do not share credentials or migrate test users blindly.
- Create the new company and invite Becky as its first admin, then invite the actual confirmer and cashiers. Confirm each person accepts their own invitation, sets a private password, and sees only the expected role's views. Do not invite real people before approval and email/redirect verification.
- Configure the required balance types and five devices. Set each device's morning and night cashier assignment using the normal admin controls; check dates and time zone.
- Before operational transactions, obtain the real initial confirmer balances and physical device opening balances from authorized staff, record the source and verify them against independent counts. The existing app does not yet enforce independent approval of initial balances; this is a manual launch gate, not a completed automated control.
- Confirm the new company has no inherited funding, allocations, receipts, reports, shifts, balance snapshots, or test balances. A new project should start empty; verify rather than assume. Preserve and secure the old test workspace separately.

## Required acceptance checks

- In a disposable local or isolated Supabase project, run `scripts/verify-live.mjs` only with its loopback guard and perform full admin → confirmer → cashier transfers, dispute and correction, receipt confirmation, shift opening/closing/review and handover. Verify the CSV content, not only the download.
- Test amount precision, zero/negative values, backdated limits including later low points, duplicate clicks, retries, competing allocations, and role/company isolation via direct requests. Check the platform admin cannot read tenant financial records through the application role. A database owner and service-role holder retain privileged database access.
- Verify every desktop/tablet/mobile workflow and navigation, invitation and recovery emails, Netlify domain and redirects. The available browser host and isolated Supabase service have not been available here, so these checks are not complete.
- Verify first real balances with the business owner. Keep the in-app production-readiness warning until every mandatory check has passed.

## Backup and rollback

Before any migration or cutover, create a provider-supported backup appropriate to the current plan and separately encrypted backup storage, and test restoring it to a separate project. Record recovery point and application commit. A CSV export is not a complete backup. Confirm the real production provider's current backup and restore capabilities.

If rollout fails, stop new financial writes and preserve the database, audit logs and deployment details. Roll back to a compatible application and schema only after checking 021's permission changes; restoring the old app alone may leave allocations disabled, and restoring old insertion grants would bypass safeguards. Prefer a reviewed forward fix. Restoring a database backup can lose transactions created afterward, so assess and reconcile the gap before any restore. Re-verify authorization, balances and the full workflow before resuming.

## Migration files in execution order for an empty project

```text
202612140001_initial.sql
202612150001_service_role_grants.sql
202612150002_activity_history.sql
202612150003_confirmer_balances.sql
202612150004_company_logo.sql
202612150005_backfill_activity.sql
202612150006_staff_activity_scope.sql
202612160001_cashier_same_day_corrections.sql
202612160002_daily_records.sql
202612160003_device_shift_foundation.sql
202612160004_simple_shift_flow.sql
202612160005_transfer_confirmation.sql
202612160006_cashier_report_limits.sql
202612160007_link_device_shifts.sql
202612160008_transfer_sent_time_order.sql
202612160009_confirmer_allocation_corrections.sql
202612160010_standing_device_shift_assignments.sql
202612160011_relax_device_shift_handover.sql
202612160012_submit_device_shift.sql
202612180013_shift_review_reconciliation.sql
202612180014_admin_balance_ledger.sql
202612180015_reconciliation_exclusions.sql
202612180016_guard_shift_review.sql
202612180017_meaningful_shift_review.sql
202612190018_account_deletion.sql
202612190019_detect_company_timezone.sql
202612190020_admin_profile_edit.sql
202612190021_dated_allocation_idempotency.sql
```
