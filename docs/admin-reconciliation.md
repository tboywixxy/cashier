# Admin reconciliation

Company admins can open **Reconciliation** at `/dashboard/reconciliation`. It uses the existing tables and report RPCs through migration `202612210030_shift_scoped_reports.sql`; this feature adds no database migration and writes no financial records.

Choose a business date and Morning, Night or all shifts. The page contains two spreadsheet-style tables: Confirmers and Cashiers. Each shows sent, reported received, reported left and the receipt difference; the confirmer table also shows sent to cashiers. Differences are highlighted red and missing reports amber.

## Comparisons

- Admin → confirmer: the admin's actual funding records, with latest amount corrections, versus the confirmer's independently reported received amount for that date, period and money type. Historical receipt amounts do not replace the admin's original records.
- Confirmer → cashier: all recorded allocations for one cashier/device shift and money type versus the cashier's reported received amount. Multiple senders are added together before comparing the report once.
- A missing report is not zero. An explicit reported zero is compared normally. Reports without transfers, transfers without reports, inactive staff and inactive money types with activity remain visible.
- Each receipt difference is shown on its own row, with less or more received stated explicitly. Confirmer rows also flag a balance difference when reported received minus sent to cashiers does not equal reported left. Different people, shifts and money types are not netted together.
- Latest exclusion events are honored. Excluded entries are omitted from sent totals and force a Check records label because the independent report may include them. Missing or inconsistent shift links also force review; unknown-shift records remain visible under either shift filter.
- The page uses corrected transfer amounts. Original records and correction history remain in Activity; Check records links there for entries requiring review.

## Limits

A zero difference on a confirmer row means both the receipt and the reported left calculation agree for that shift; on a cashier row it means only that sent and reported received agree. Cashier money left is displayed as staff-reported. The confirmer balance check assumes no carry-in or other movement outside the displayed shift; the current workflow does not capture a complete opening balance and money-used/paid-out ledger necessary to verify closing balances or prove that no money is missing. The page does not approve shifts, certify full reconciliation or change source records.

The screen loads all source pages rather than relying on the recent-records 100-row limit. Amounts are read as decimal text and compared using integer cents. It uses the signed-in company admin's RLS client; no service-role credentials are needed. A failed source query fails the page rather than displaying a partial total. Refresh to obtain current records; the separate source reads are not a single database snapshot.

Verification: calculation tests cover missing/zero reports, multiple senders, shift/device/type separation, large amounts, corrections, exclusions, orphaned records and inconsistent reports. The existing lint, typecheck, test and production build commands apply. Chrome review used existing records without adding or changing transactions.
