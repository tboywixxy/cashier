# Cashier Records

Multi-company cashier records MVP built with Next.js App Router, TypeScript, Tailwind CSS, Supabase Auth, and PostgreSQL RLS. Companies share the same application and are isolated by `company_id` policies. E-dollar Group can be created through the platform dashboard; the source does not hardcode it.

## Setup

1. Create a new Supabase project dedicated to this app. Do not reuse an Eclat project.
2. Run `supabase/migrations/202612140001_initial.sql` in the Supabase SQL editor, or apply migrations with the Supabase CLI. Never run the demo seed in production.
3. Copy `.env.example` to `.env.local` and fill in the project URL, publishable key, service-role key, and public app URL. Keep `.env.local` private. The service-role key is used only in role-checked server actions for company creation and invitations/staff changes.
4. In Supabase Auth settings, disable public sign-up. Allow email/password sign-in for invited users. Configure Site URL to your app URL and add `<APP_URL>/auth/confirm` to redirect URLs.
5. Configure **invite** and **recovery** email templates for SSR token-hash verification. The invitation link should point to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite`; recovery should use `type=recovery`. Test both templates in the target environment.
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
- Confirmer sees assigned funding, records actual receipts and allocations, and tracks acknowledgements.
- Cashier sees only own allocations/reports, acknowledges receipts or flags differences, and submits morning/night reports.
- Submitted financial rows cannot be updated or deleted through normal database operations. Corrections record the previous and new amount, author, reason, and timestamp. Corrections are visible with each entry.
- Amounts are PostgreSQL `numeric(20,2)` and read through RLS-aware views that cast them to decimal text. Same-type comparisons use `BigInt` cents. No cross-type totals or inferred fee calculations are shown.
- Subscription expiry and suspension block new financial entries in RLS and in the transactional report RPC. History and admin exports remain readable.
- `business_date` is selected in the company's IANA timezone; audit timestamps use `timestamptz` (UTC internally).

The platform restriction is an **application credential and RLS** boundary. A database owner or holder of the service-role key can read production data. Protect those credentials with your hosting provider's secret storage and limit who can access the Supabase project.

## Email, backup, and operations

For real staff, configure a production SMTP provider and verified sending domain in Supabase Auth. The default test sender has limits and is not suitable for dependable invitations or password resets. Check email deliverability and expiry links before onboarding staff.

Company admins can export each record table as CSV from the dashboard. Exports include IDs so records can be joined and corrections reconstructed. For database recovery, schedule encrypted `pg_dump` backups to separate storage and test a restore regularly. Supabase Free does not include automatic database backups; CSV exports are not a complete database backup.

Use a dedicated production Supabase project and deploy the Next.js app with the four environment variables. Apply migrations before deploying application code. Review RLS and email settings after any Supabase upgrade. Monitor auth failures, invitation errors, database size, and backup jobs.

## Verification

Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`. A live Supabase project is needed to verify Auth and PostgreSQL RLS end to end. With a local Supabase instance, run `ALLOW_LIVE_TEST=true npm run test:live` (set that variable in PowerShell with `$env:ALLOW_LIVE_TEST='true'` first). The script creates fictitious users and records and tests all four roles, two companies, cross-company IDs, platform denial of financial tables, cashier-to-cashier denial, invitation/deactivation, expiry, an unacknowledged allocation, a mismatched receipt, a missing night report, and a correction. Also check invitation/reset emails and CSV downloads manually in a browser. Do not ship before those live checks pass.

## MVP limits

No payment checkout, automated billing, attachments, graphical analytics, or accounting reconciliation. An acknowledged difference stays flagged for review; this version does not include a separate resolution state. Day view uses a selected date, while confirmer/cashier history shows the latest 100 entries. For high-volume customers, add pagination and a dedicated review queue.

References: [Supabase SSR client and proxy](https://supabase.com/docs/guides/auth/server-side/creating-a-client?framework=nextjs), [Supabase invitation API](https://supabase.com/docs/reference/javascript/auth-admin-inviteuserbyemail), [Next.js async cookies](https://nextjs.org/docs/app/api-reference/functions/cookies).
