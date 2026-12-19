# Account deletion

Company admins can delete cashier and confirmer accounts in their own company from **Team → Members → Delete account**. They cannot delete themselves or other admins.

The platform (super) admin can use **Companies → Delete company and team**. This deletes the entire company and all of its admins, confirmers, and cashiers, including inactive accounts. The review page lists the affected accounts and requires the exact company name. Staff deletion requires the exact staff email. If membership changes after review, deletion is rejected until the page is refreshed.

## Enable in production

1. Apply `supabase/migrations/202612190018_account_deletion.sql` to the existing Supabase project, after migrations 001–017. Run the complete file in Supabase's SQL Editor or use the project's normal migration deployment process. The migration is transactional and is intended to run once.
2. Deploy the application. Deployment before the migration is safe: deletion controls remain unavailable while existing account features continue to work.
3. Keep the existing **server-only** `SUPABASE_SERVICE_ROLE_KEY` and `NEXT_PUBLIC_SUPABASE_URL` available to Netlify Functions. No additional environment variables are required. Never expose the service-role key with a `NEXT_PUBLIC_` prefix.

No live accounts are deleted by the migration, build, or automated tests. This change has not been exercised by deleting production accounts.

## What is retained

Deletion immediately blocks database access, including outstanding user JWTs, and marks the affected profiles inactive. The server then calls Supabase `auth.admin.deleteUser(id, true)`, Supabase's irreversible soft deletion: sign-in credentials and identities are removed while the Auth ID remains available for foreign keys. This is permanent account deletion, separate from the reversible Deactivate control.

Company/profile tombstones, historical names and role/company references, immutable financial records, activity history, and existing company logos are retained. Company deletion removes the company from normal management after completion; it does not erase financial history or purge stored files. Deleted accounts cannot be reactivated. A later invitation to the same email creates a new identity and does not inherit old records.

Reference: [Supabase deleteUser API](https://supabase.com/docs/reference/javascript/auth-admin-deleteuser). Existing JWTs can outlive Auth deletion, so database policies and definer-RPC checks also enforce the deletion marker; see [Supabase user management](https://supabase.com/docs/guides/auth/managing-user-data).

## Interrupted deletion

The database saves the authorized account IDs before any Auth calls. Access remains blocked if an Auth call or network request fails. The Team/Companies list displays **Deletion pending** with **Continue deletion**. Retry uses the saved list and processes only unfinished identities; it cannot include additional accounts. Each action handles up to 10 identities, so large companies may need multiple continuations. Do not report deletion complete until Supabase confirms every identity and the completion audit is saved.

If retry keeps failing, the project owner should inspect the Supabase Auth logs. Storage ownership can prevent an Auth deletion; resolve that ownership deliberately rather than deleting unrelated files. Do not clear deletion markers or reactivate partial deletions.

## Validation

`npm test` includes a PGlite integration test applying every migration. It checks role/tenant boundaries, confirmation and member-list changes, access revocation with outstanding JWTs, retained financial/history rows, company-wide deletion including multiple admins, and idempotent partial completion. Auth calls are mocked in orchestration tests; no production credentials or accounts are used.

For a live acceptance test after deployment, use a disposable company with dedicated test mailboxes. Confirm a company admin can delete its cashier/confirmer but cannot delete another tenant or admin. Then confirm the platform admin's company deletion lists every team member, blocks all of their sessions, and disappears only after completion. Historical records should remain available to authorized history views. Never use a real operating company for this test.
