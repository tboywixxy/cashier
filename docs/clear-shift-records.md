# Clear a mistaken shift submission

Apply `supabase/migrations/202612310048_admin_clear_shift_records.sql` after all earlier migrations, then deploy the matching application. The quick submission forms now use transactional database functions from this migration, so deploy the database update first. Applying the migration does not clear any existing records.

In admin, select the business date and shift. **Clear all records** is available above the confirmer table, the selected device's cashier table, the Telecel table, and each Customer Care tab. If the page contains several people or shifts, choose the person and shift beside the button. The centered confirmation shows the name, date, shift, and what will be cleared. Cancel or Escape closes the popup without changing records.

The reset covers all money types in that selection:

- Cashier: clears the name from that device shift, reports, opening and closing balances, wallet readings, review markers, and transfers to the selected device shift. The empty shift can be claimed again, including by the correct cashier if the wrong name was entered. Standing team assignments are not deleted.
- Confirmer: clears that person's shift reports, admin funding for that shift, and their outgoing transfers for that day and shift. Their Telecel reports are a separate page and reset.
- Telecel or Customer Care: clears that person's submitted times in the selected shift and staff tab. Other staff tabs and the other shift remain intact.

Linked transfer totals update wherever those transfers are shown. Staff submissions for other people, dates, devices, and shifts are retained. Existing later shift records and their links are retained; a reset does not rewrite another shift's reported opening or closing balance.

After clearing, the popup provides **Open resubmission form** and **Copy resubmission link**. Share that link with the staff member when correcting an earlier date. It fixes the form to the cleared date, shift, device, or report times; staff use today's passcode. For today's cleared shift, the normal quick form also accepts a fresh submission.

With migration 049 and the staff date picker, the ordinary quick form also accepts a cleared historical date. See [filling missed reports](backdated-reports.md) for the date picker and duplicate submission rules.

Only an active, entitled company admin can clear their own company's records. The database compares the confirmation version with the current records and refuses a stale popup. Each reset is one transaction, with a retained immutable snapshot in `admin_report_clears` and an `admin.report_cleared` audit event. The snapshot is not included in staff form data. Existing financial mutation guards allow only the exact archived rows to be deleted within that admin's reset transaction.

Verification: `node --test tests/report-clear*.test.mjs` checks staff and company isolation, stale confirmations, full cashier name/amount resets, linked dependencies, confirmer and remittance scopes, same-day and historical resubmission, archive protection, rollback on a failed reset or submission, and successful reset feedback after a cache failure. Run the ordinary lint, type check, test, and build checks before deployment.

Local verification on 31 December 2026: all 10 reset tests, type checking, lint, and the production build passed. The full suite also reported existing authentication and account-deletion test failures; the same failures were reproduced against the unchanged Git HEAD. Browser preview was unavailable in this session, so the popup still needs a visual check on the deployed app or a working local browser session. No live records were cleared.
