# QA isolation deployment rehearsal (not deployment-ready)

Do not apply any SQL in supabase/drafts to production. These files are isolated-test prototypes, not numbered migrations or a complete feature. Classification is not granted to application users. The production-readiness warning remains in force.

## Before deployment can be prepared

- Implement an atomic activation operation for exactly the six owner-confirmed transfers and two confirmed shifts. Lock relevant company, confirmer/type and device/shift records; verify IDs, references, company, dates, amounts, confirmed responses, linked records and full subsequent activity again at activation time. Refuse duplicate matches, changed records and balances that would become negative. Avoid applying one classification before the other seven and all dependent calculations are ready.
- QA-aware calculations must cover every operational read and write, including dated limits, correction guards, confirmer and admin dashboards, shift review comparisons, cashier views, reports and CSV exports. Historical/audit exports need a clearly labeled explicit audit mode, not silent loss of records.
- Finalize the verified-opening workflow: warn the cashier when previous information is synthetic or unverified, require a manually confirmed value and meaningful explanation, persist the verification and audit event, enforce the policy in the database, and test backdated and concurrent openings. Recorded historical closings including 75 must remain untouched. The draft handover prototype does not cover all edge cases or display the required warning.
- Define and test an explicit reviewed policy for cases where other live shifts already descend from test shifts; never retroactively assume their recorded closing is real or synthetic. Re-run a read-only impact comparison immediately before activation.
- Test full role and tenant boundaries, RLS, concurrent allocation/classification/correction/opening and idempotent retry against an isolated Supabase instance with real Auth and PostgREST; test end-to-end in browser. Test real invitation and recovery emails separately with dedicated accounts.
- Verify the production Voda inspection results separately and agree an audit-preserving resolution. No Voda records are QA targets by implication.

## Proposed order, after all gates pass

1. Confirm the project identity, current migration history, operational freeze, restorable backup and a staffed deployment window. Rehearse on an isolated project with representative synthetic data; never use operational accounts or data for new QA.
2. Apply reviewed numbered migrations in order. Migration 202612190021 must be coordinated with its matching application: old clients cannot create allocations afterwards and updated clients fail closed before installation. The future QA isolation migration(s) must be numbered after 021 and include safe activation controls; they do not exist yet.
3. Deploy the matching application, run the approved read-only preflight and review the before/after comparison. Only then may the authorized activation be run, under the operational freeze, with an audit record.
4. Verify grants, company and role isolation, balances, exports, handovers, exact retry, and verified opening. Confirm live balances with business owners before allowing transactions.

## Rollback principles (not an executable rollback)

Pause writes and record incident time and affected requests. Preserve immutable source records, audit events, classifications and any subsequently accepted transactions. Reverting the app alone may fail because 021 revoked the old allocation RPC and direct inserts; never restore old grants or allow an older client to bypass idempotency. A forward corrective migration compatible with the active application and a documented business review is preferred. Restoring an entire database backup can discard later legitimate transactions: do not restore or rewrite records without a tested recovery plan and reconciliation. Any classification reversal must be an audited, concurrency-safe operation, with before/after ledger and handover checks; the draft has no reversal operation. Resume only after role, balance and end-to-end verification.
