# QA isolation preview — awaiting database results

This is a **read-only review**, not an isolation operation. The owner confirmed the six references and two shift IDs below are synthetic. The live IDs, linked records, current exclusion statuses and resulting balances have not been independently verified in this environment: the configured service account received permission errors, the available platform administrator is intentionally blocked from company financial records, and the company-admin browser session was unavailable.

| Expected kind | Reference | Business date | Amount | Database ID status |
| --- | --- | --- | ---: | --- |
| Funding | QA-TEST-20261218-01 | 2026-12-20 | 1.00 | Historical local proposal lists `adb1603d-6fb5-49fb-82ee-736db1a4c883`; unverified |
| Allocation | QA-TEST-20261218-01-A | 2026-12-20 | 1.00 | Historical local proposal lists `d06ac914-6444-4bf2-b7ee-466d42770f05`; unverified |
| Funding | QA-TEST-20261218-02 | 2026-12-20 | 1.00 | Historical local proposal lists `18370f2d-8fb7-411c-9c0d-776e5f841b42`; unverified |
| Allocation | QA-TEST-20261218-02-A | 2026-12-20 | 1.00 | Historical local proposal lists `7f69950e-4362-449c-a3a1-739f3f63878c`; unverified |
| Funding | QA-TEST-20261222-DEEP-01 | 2026-12-22 | 10.00 | Not resolved |
| Allocation | QA-TEST-20261222-DEEP-01-A | 2026-12-22 | 7.00 | Not resolved |

The proposed IDs above come from `supabase/review_qa_exclusions.sql`, an earlier local review file. **Do not execute that file**: it contains write calls. The IDs can only be used as comparison evidence, not as verified matches. The owner also identified morning shift `33a285fe-864f-4445-afc0-ddfb4b8ba3cb` and night shift `fff4a367-7fd8-4dc2-aad1-568f30011ac2` as QA; their current rows and relationships remain unverified here.

## Obtain the preview

A database owner should first confirm the target project, then run each of these files separately in the Supabase SQL Editor, using an account permitted to read the relevant company financial data:

1. `supabase/preview_confirmed_qa.sql` is one read-only `SELECT`. It lists every expected reference with its match count and rows, expected shift matches, linked confirmations, receipts, review notes, reports, report lines, corrections, exclusions and audit events. It also shows other allocations on linked shifts and recursive subsequent handover dependencies. Categories ending in `not_automatically_qa` or `not_confirmed_qa` require separate review; same-date snapshots are candidates only because they have no transfer foreign key.
2. `supabase/preview_qa_ledger_impact.sql` is one read-only `SELECT`. For each company, confirmer, balance type and recorded business date affected by exact-reference matches, it compares the operational and reconciliation ledgers with a **hypothetical** removal of those matches. It includes later dates and marks hypothetical negative balances. This is not an implementation and does not confirm that a correction, snapshot, shift or unrelated transfer is QA. If the initial balance is missing, balances are null rather than assumed zero.

Return both result sets for review. They can contain private names, notes and financial history; share them only through a trusted channel. Never share passwords, access tokens, recovery links, or service-role keys. A zero match, duplicate reference, mismatch in company/date/amount/party, missing initial balance, unexpected correction, negative counterfactual balance, or linked legitimate record blocks isolation until investigated. Inspect all downstream shift balances and handovers as well as the ledger; a ledger counterfactual alone cannot prove that subsequent real shifts are consistent.

The exact Voda transactions and reference `jhghg` are not targets. Do not classify or modify them, corrections, entire devices, people, standing assignments, or all records on a date based solely on proximity. Keep production operations disabled under the existing readiness warning until the actual preview and an audit-preserving isolation design have been reviewed and verified.
