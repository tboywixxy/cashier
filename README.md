# Cashier Records

Multi-company cashier records MVP built with Next.js App Router, TypeScript, Tailwind CSS, Supabase Auth, and PostgreSQL RLS. Companies share the same application and are isolated by `company_id` policies. E-dollar Group can be created through the platform dashboard; the source does not hardcode it.

Admin **Clear all records** and scoped resubmission require migration `202612310048_admin_clear_shift_records.sql` before deploying the matching app. See [clearing mistaken shift submissions](docs/clear-shift-records.md) for the exact scope and resubmission steps.

Staff date pickers and duplicate submission checks also require `202701010049_backdated_quick_reports.sql`, applied after migration 048 and before deploying this app version. See [filling missed reports](docs/backdated-reports.md).

Temporary admin Voda entry requires migration `202701010050_admin_voda_to_cashiers.sql` after 049 and before deploying this app version. See [admin Voda entry](docs/admin-voda.md).

**Launch status:** The owner has identified the existing operational workspace as test data. Keep that workspace and its history separate; do not use the reconciliation-only exclusion procedure below to create clean production balances. See [the launch checklist](docs/launch-checklist.md) for the proposed separate production project, ordered migrations through 021, onboarding, verification and rollback gates. Production is not yet ready and no deployment or migration is authorized by this document.

## Device shift work in progress

The device shift, transfer, reconciliation, and review migrations through `202612180016` are drafts. Review them together and test the full workflow in an isolated project before applying them to live data. On an existing database, apply only the missing migrations in filename order; do not rerun `deploy_device_transfer.sql`. Migration `202612180016` disables the old approval RPC and requires the updated app; until it is applied, the updated review screen keeps approval disabled.

An administrator can open a transfer in Operations, select **Exclude from reconciliation**, and enter a reason. The event is retained and may be reversed with another reason. Do this separately for each test transfer, including `QA-TEST-20261218-01` and `QA-TEST-20261218-01-A` where present; references are not automatically classified. The reconciliation balance omits excluded transfers, while operational balances, reservations, device-shift comparisons, and raw CSV exports retain them. An excluded allocation can also affect a device's recorded closing or reported amount, so its shift is flagged for manual review rather than presented as a clean reconciliation. Export reconciliation exclusion events alongside raw transfers.

Shift approval requires a separate explanation for every difference, acknowledges excluded allocations, and checks the displayed expected and actual figures against the current records. If the review safeguards, exclusion status, linked report, or closing figures are unavailable, approval is disabled. A review note records the reviewer's explanation; it does not by itself correct or resolve the underlying difference.
Correcting a reviewed shift report reopens the shift for review and preserves the previous approval in activity history. Older shifts with unmatched report lines or missing closing balances must be repaired before they can be reopened or approved.

They add devices, assigned shifts, labelled reports, one-time confirmer starting balances, and immutable transfer responses and problem reviews. Existing funding and allocation records stay in place; historical receipts and acknowledgements remain readable, and historical allocations are not guessed onto devices. New allocations reserve available funds immediately; direct entry of new legacy receipts and acknowledgements is disabled. Only company admins can set a confirmer's one-time initial balance. This amount is the balance before all recorded historical receipts and allocations included in the calculation. Set and verify that baseline carefully to avoid double-counting. No starting balance is inferred from historic snapshots.

The cashier device shift flow is: enter opening balances, then enter a reported amount and closing balance for each balance type, then submit once for admin review. `202612160012_submit_device_shift.sql` adds the combined submission. Earlier dates and pending admin reviews do not block the next shift after `202612160011_relax_device_shift_handover.sql` is applied. Existing reports with a separate closing step remain usable.

## Setup

1. Create a new Supabase project dedicated to this app. Do not reuse an Eclat project.
2. Run the SQL files in `supabase/migrations` in filename order in the Supabase SQL editor, or apply migrations with the Supabase CLI. On an existing database, apply only files that have not already run. The activity backfill reconstructs events for existing financial records without duplicating events already logged. Migrations `202612160006` and `202612160007` add report limits and link each device's shifts to their predecessors; `202612160008` rejects future sent times; `202612160009` adds confirmer allocation problem resolution; `202612160010` adds standing Morning/Night cashier assignments and backfills each device's most recent cashier for each shift; `202612160011` makes earlier shifts a balance reference instead of a prerequisite, removes the opening approval gate, and lets skipped dates be filled later. Cashier closing balances still await admin review, but that review does not block another date. Never run the demo seed in production. If the initial file was run in the SQL Editor, do not run it again; its migration-history indicator may still show it as missing.
3. For local development, copy `.env.example` to `.env.local` and fill in the existing project credentials. Keep `.env.local` private and its app origin local. For Netlify production, use the values in `.env.production.example` in the hosting environment, not the local file. The service-role key is used only in role-checked server actions for company creation and staff account changes.
4. In Supabase Auth settings, keep public sign-up disabled and email/password sign-in available for invited users. For E-Dollar Group, set Site URL to `https://edollar-group.netlify.app` and allow `https://edollar-group.netlify.app/auth/confirm`. This callback is the existing browser page at `src/app/auth/confirm/page.tsx`.
5. Follow [production authentication configuration](supabase/AUTH_REDIRECT_CONFIGURATION.md) for the exact Netlify variables, production allowlist, email template links, and live checks. The callback supports token hashes, PKCE codes, and default Supabase email fragments. Invitations and recovery lead to `/set-password`, then `/dashboard`; other verified email links lead to `/dashboard`.
6. Create the product owner's user in Supabase Auth admin (not public sign-up). Copy its UUID and run the bootstrap SQL below once, substituting the real UUID, name, and email. Sign in at `/login`, create E-dollar Group and its first company admin without an invitation email. Company admins can then add team members the same way.
7. Run `npm install`, then `npm run dev`.

```sql
insert into public.profiles (id, company_id, full_name, email, role)
values ('OWNER_AUTH_USER_UUID', null, 'Product Owner', 'owner@example.com', 'platform_admin');
```

## Environment variables

| Variable | Use |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Browser-safe publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only auth admin operations; never expose in a client bundle |
| `NEXT_PUBLIC_APP_URL` | Exact app origin: Netlify production uses `https://edollar-group.netlify.app`; local development uses `http://localhost:3000` |
| `APP_URL` | Optional server override for authentication redirects; set to the same production origin in Netlify Functions |

Authentication emails use the configured origin only, never request Host headers. Missing configuration, loopback origins in deployed builds, and insecure remote origins fail before an invitation or reset is sent. `APP_URL` takes precedence over `NEXT_PUBLIC_APP_URL`; keep both aligned. Rebuild/redeploy Netlify after changing variables, since `NEXT_PUBLIC_*` values are embedded at build time.

## Roles and data rules

The simplified transfer and daily report screens require all migrations through `202612200026_remove_starting_balance.sql`. Apply missing migrations in filename order and deploy the matching app together: the new database rules disable legacy transfer entry points. The admin records money sent. Confirmers and cashiers independently report how much they received and have left; their reports do not create additional transfers. Confirmers record transfers to each cashier, which count immediately. Starting balances are no longer entered or required; without one, the app cannot calculate a reliable available-funds limit and does not block a transfer based on that calculation. Historical starting values remain in the database. The three supported money types are Naira, Voda and MTN. Older unconfirmed entries retain their original status and are not silently credited to the recipient. Existing Moniepoint history is not deleted by these migrations and can remain in historical exports.

Account deletion is available after applying `202612190018_account_deletion.sql`: company admins delete their own cashiers/confirmers from Team, while the platform admin deletes an entire company and all its accounts from Companies. The review page requires typed confirmation. Access is revoked immediately; financial history is retained. See [account deletion setup and recovery](docs/account-deletion.md) before enabling it in production.

- Platform admin sees company metadata, staff counts, and subscription controls. RLS provides no platform policy on funding, receipts, allocations, acknowledgements, reports, lines, or corrections. No platform app API returns these rows.
- Company admin sees its company records, can add/deactivate/reactivate staff, manage balance types/timezone, and export CSV files.
- Confirmers see money from the boss and money sent to cashiers, report what they received and have left, and record cashier transfers without a confirmation step.
- The admin overview shows daily incoming and outgoing transfers separately for each money type. It also shows staff-reported amounts.
- Cashiers see the money the confirmer recorded sending. They report what they actually received and have left, then finish their shift.
- Submitted financial rows cannot be updated or deleted through normal database operations. Corrections record the previous and new amount, author name and role, reason, and timestamp. Corrections are visible with each entry.
- The Activity page shows the full company history to admins. Cashiers and confirmers see only financial activity they performed or that affects them, including admin corrections to their records. Team account creation and company administration remain in the admin history. New financial entries are recorded by database triggers, including their original business date and actual change timestamp. Activity events cannot be edited or deleted.
- Amounts are PostgreSQL `numeric(20,2)` and read through RLS-aware views that cast them to decimal text. Same-type comparisons use `BigInt` cents. No cross-type totals or inferred fee calculations are shown.
- Subscription expiry and suspension block new financial entries in RLS and in the transactional report RPC. History and admin exports remain readable.
- `business_date` is selected in the company's IANA timezone; audit timestamps use `timestamptz` (UTC internally).

The platform restriction is an **application credential and RLS** boundary. A database owner or holder of the service-role key can read production data. Protect those credentials with your hosting provider's secret storage and limit who can access the Supabase project.

## Email, backup, and operations

Company creation and team member creation do not send invitation emails. The admin may set a password of at least 12 characters when creating an account. If it is left blank, the initial password can be set later under Companies for company admins or Members for team members. Password recovery still uses email; configure a production SMTP provider and verified sending domain for that flow.

Supabase's built-in Auth email sender has strict project-wide rate limits. Configure custom SMTP or the Send Email hook for password recovery, then check Authentication > Rate Limits. Apply the activity migration before adding staff so account creation can be recorded.

Company admins can export each record table and the activity history as CSV from the dashboard. Exports include IDs so records can be joined and corrections reconstructed. For database recovery, schedule encrypted `pg_dump` backups to separate storage and test a restore regularly. Supabase Free does not include automatic database backups; CSV exports are not a complete database backup.

Use the existing production Supabase project and deploy the Next.js app with the environment variables above. Apply any separately reviewed migrations before deploying application code that requires them. Authentication redirect configuration does not require a migration. Review RLS and email settings after any Supabase upgrade. Monitor auth failures, invitation errors, database size, and backup jobs.

## Verification

Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`. A live Supabase project is needed to verify Auth and PostgreSQL RLS end to end. With a local Supabase instance, run `ALLOW_LIVE_TEST=true npm run test:live` (set that variable in PowerShell with `$env:ALLOW_LIVE_TEST='true'` first). The script creates fictitious users and records and tests all four roles, two companies, cross-company IDs, platform denial of financial tables, cashier-to-cashier denial, invitation/deactivation, expiry, an unacknowledged allocation, a mismatched receipt, a missing report, and a correction. Also check invitation/reset emails and CSV downloads manually in a browser. Do not ship before those live checks pass.

After applying the SQL migrations to the hosted project, run `npm run check:live-schema`. This read-only check confirms the activity, confirmer balance, company image, and device shift schema are present, then reports how many correction events are in Activity. Pass a cashier UUID after `--` to require a correction event for that cashier, for example `npm run check:live-schema -- CASHIER_UUID`. It does not create or change records.

## MVP limits

No payment checkout, automated billing, attachments, graphical analytics, or accounting reconciliation. The app records the boss's transfer as funding, allocations to individual cashiers, daily cashier amounts, and confirmer starting/closing balances; it does not yet produce one consolidated printable daily report or calculate expected closing balances. An acknowledged difference stays flagged for review; this version does not include a separate resolution state. Corrections currently change amounts, not report dates or notes. Cashier reports can be found by business date, and the Activity page is paginated; confirmer history still shows the latest 100 entries.

References: [Supabase SSR client and proxy](https://supabase.com/docs/guides/auth/server-side/creating-a-client?framework=nextjs), [Supabase invitation API](https://supabase.com/docs/reference/javascript/auth-admin-inviteuserbyemail), [Next.js async cookies](https://nextjs.org/docs/app/api-reference/functions/cookies).
