# Cashier Records

Multi-company cashier records MVP built with Next.js App Router, TypeScript, Tailwind CSS, Supabase Auth, and PostgreSQL RLS. Companies share the same application and are isolated by `company_id` policies. E-dollar Group can be created through the platform dashboard; the source does not hardcode it.

## Setup

1. Create a new Supabase project dedicated to this app. Do not reuse an Eclat project.
2. Run the SQL files in `supabase/migrations` in filename order in the Supabase SQL editor, or apply migrations with the Supabase CLI. If the initial migration was already run, apply only the newer files: `202612150001_service_role_grants.sql`, `202612150002_activity_history.sql`, `202612150003_confirmer_balances.sql`, `202612150004_company_logo.sql`, `202612150005_backfill_activity.sql`, `202612150006_staff_activity_scope.sql`, then `202612160001_cashier_same_day_corrections.sql`. The backfill reconstructs activity for existing financial records, including corrections, without duplicating events already logged. The final migration restricts cashier report corrections to the company's current business date. Never run the demo seed in production. If the initial file was run in the SQL Editor, do not run it again; its migration-history indicator may still show it as missing.
3. Copy `.env.example` to `.env.local` and fill in the project URL, publishable key, service-role key, and public app URL. Keep `.env.local` private. The service-role key is used only in role-checked server actions for company creation and invitations/staff changes.
4. In Supabase Auth settings, disable public sign-up. Allow email/password sign-in for invited users. Configure Site URL to your app URL and add `<APP_URL>/auth/confirm` to redirect URLs.
5. For production, configure custom SMTP and **invite** and **recovery** email templates for token-hash verification. The invitation link should point to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite`; recovery should use `type=recovery`. The callback also accepts Supabase's default email links for local testing. Test both flows in the target environment.
6. Create the product owner's user in Supabase Auth admin (not public sign-up). Copy its UUID and run the bootstrap SQL below once, substituting the real UUID, name, and email. Sign in at `/login`, create E-dollar Group, and invite its first company admin.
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
| `NEXT_PUBLIC_APP_URL` | Exact app origin for invitation and reset redirects |

## Roles and data rules

- Platform admin sees company metadata, staff counts, and subscription controls. RLS provides no platform policy on funding, receipts, allocations, acknowledgements, reports, lines, or corrections. No platform app API returns these rows.
- Company admin sees its company records, can invite/deactivate/reactivate staff, manage balance types/timezone, and export CSV files.
- Confirmer sees assigned funding, records actual receipts and allocations, tracks acknowledgements, and records starting/closing balances by date, shift, and balance type.
- The admin Operations page shows confirmer starting/closing balances and totals funding, receipts, and cashier allocations separately for each balance type and selected date. It does not infer a closing balance.
- Cashier sees only own allocations/reports, acknowledges receipts or flags differences, and submits morning/night reports.
- Cashiers may submit a missed report for an earlier business date and find older reports by date. Both cashiers and company admins can correct report amounts without overwriting the original.
- Submitted financial rows cannot be updated or deleted through normal database operations. Corrections record the previous and new amount, author name and role, reason, and timestamp. Corrections are visible with each entry.
- The Activity page shows the full company history to admins. Cashiers and confirmers see only financial activity they performed or that affects them, including admin corrections to their records. Team invitations and company administration remain in the admin history. New financial entries are recorded by database triggers, including their original business date and actual change timestamp. Activity events cannot be edited or deleted.
- Amounts are PostgreSQL `numeric(20,2)` and read through RLS-aware views that cast them to decimal text. Same-type comparisons use `BigInt` cents. No cross-type totals or inferred fee calculations are shown.
- Subscription expiry and suspension block new financial entries in RLS and in the transactional report RPC. History and admin exports remain readable.
- `business_date` is selected in the company's IANA timezone; audit timestamps use `timestamptz` (UTC internally).

The platform restriction is an **application credential and RLS** boundary. A database owner or holder of the service-role key can read production data. Protect those credentials with your hosting provider's secret storage and limit who can access the Supabase project.

## Email, backup, and operations

For real staff, configure a production SMTP provider and verified sending domain in Supabase Auth. The default test sender has limits and is not suitable for dependable invitations or password resets. Check email deliverability and expiry links before onboarding staff.

Supabase's built-in Auth email sender currently permits only two emails per hour across the entire project. Invitations and password recovery share that limit. Upgrading the Supabase plan alone does not increase it; configure custom SMTP or the Send Email hook, then check Authentication > Rate Limits. During local development, a company admin can choose **Create test link** on Team > Invite staff. This creates a one-time invitation without sending email. Copy the link and share it privately with the intended tester; it grants access to that new account. The option is disabled in production builds. Apply the activity migration before inviting staff so invitation activity can be recorded.

Company admins can export each record table and the activity history as CSV from the dashboard. Exports include IDs so records can be joined and corrections reconstructed. For database recovery, schedule encrypted `pg_dump` backups to separate storage and test a restore regularly. Supabase Free does not include automatic database backups; CSV exports are not a complete database backup.

Use a dedicated production Supabase project and deploy the Next.js app with the four environment variables. Apply migrations before deploying application code. Review RLS and email settings after any Supabase upgrade. Monitor auth failures, invitation errors, database size, and backup jobs.

## Verification

Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`. A live Supabase project is needed to verify Auth and PostgreSQL RLS end to end. With a local Supabase instance, run `ALLOW_LIVE_TEST=true npm run test:live` (set that variable in PowerShell with `$env:ALLOW_LIVE_TEST='true'` first). The script creates fictitious users and records and tests all four roles, two companies, cross-company IDs, platform denial of financial tables, cashier-to-cashier denial, invitation/deactivation, expiry, an unacknowledged allocation, a mismatched receipt, a missing night report, and a correction. Also check invitation/reset emails and CSV downloads manually in a browser. Do not ship before those live checks pass.

After applying the SQL migrations to the hosted project, run `npm run check:live-schema`. This read-only check confirms the activity, confirmer balance, and company image schema are present, then reports how many correction events are in Activity. Pass a cashier UUID after `--` to require a correction event for that cashier, for example `npm run check:live-schema -- CASHIER_UUID`. It does not create or change records.

## MVP limits

No payment checkout, automated billing, attachments, graphical analytics, or accounting reconciliation. The app records the boss's transfer as funding, allocations to individual cashiers, morning/night cashier amounts, and confirmer starting/closing balances; it does not yet produce one consolidated printable shift report or calculate expected closing balances. An acknowledged difference stays flagged for review; this version does not include a separate resolution state. Corrections currently change amounts, not report dates, shifts, or notes. Cashier reports can be found by business date, and the Activity page is paginated; confirmer history still shows the latest 100 entries.

References: [Supabase SSR client and proxy](https://supabase.com/docs/guides/auth/server-side/creating-a-client?framework=nextjs), [Supabase invitation API](https://supabase.com/docs/reference/javascript/auth-admin-inviteuserbyemail), [Next.js async cookies](https://nextjs.org/docs/app/api-reference/functions/cookies).
