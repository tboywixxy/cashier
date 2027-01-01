# Fill a missed staff report

Apply the complete `supabase/migrations/202701010049_backdated_quick_reports.sql` file in Supabase's SQL Editor after all migrations through 048, then deploy the matching app. This migration changes the quick submission functions and reloads the API schema cache. It does not change existing reports. Deploy the database update first to avoid the app/database version mismatch error.

On Cashier, Confirmer (shift or Telecel), or Customer Care, choose **Report date** and press **View date**. Today and past dates are allowed. Staff enter today's passcode even when filling an older report. Draft amounts are stored separately for each selected date.

- Cashier: choose the device and shift. A submitted device/date/shift displays **Already submitted**, shows the submitting name, and disables submission, including when the saved amounts are zero.
- Confirmer: enter the name and choose the shift. Each person can submit once for that date and shift; another confirmer's submission does not block them.
- Confirmer Telecel: each date/report time accepts one submission.
- Customer Care: each date/report time accepts two different staff members. A person who already submitted cannot submit again, and both occupied staff slots block further submissions.

The database repeats these checks while holding the same company transaction lock used by admin clearing. Stale forms and repeated requests cannot overwrite a submitted report or append duplicate financial rows. New missing historical device shifts leave existing later shift records and links unchanged.

To correct an existing submission, an admin clears its selected date/shift/person or device first. The ordinary date picker can then be used to fill the empty report. The admin's resubmission link also continues to work and fixes the cleared date, device, shift, or times. A link does not allow another submission after the report has been filled again.

Verification: `node --test tests/backdated-reports.test.mjs tests/backdated-report-actions.test.mjs tests/report-clear.test.mjs tests/report-clear-actions.test.mjs` covers historical dates, zero-valued submissions, duplicate rejection, date/shift/person/device isolation, remittance capacity, server passcodes, invalid dates, transaction rollback, staff permissions, and admin-cleared resubmission. Database tests use an isolated PGlite database and do not write live records.
