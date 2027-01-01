# Temporary Voda entry by admin

Apply the complete `supabase/migrations/202701010050_admin_voda_to_cashiers.sql` file after migration 049, then deploy this app version. The database update must come first because the forms now read the routing setting. This migration keeps existing financial records and keeps Voda active for cashier reports.

In admin, open the required cashier/device and select the date and Morning or Night shift. A small **Voda sent** form appears above the existing cashier report. Enter the **total** sent by admin for that device and shift and press **Save**. Repeated saves of the same total do not add it again. To change it, enter the revised total; reductions create audited corrections. If another save changed the total, refresh before retrying.

The amount feeds the existing cashier received comparison and expected closing calculation. Cashier form labels and report headings retain their current wording. The admin sender does not appear as a confirmer in reconciliation. Historical confirmer transfers keep their original attribution and are included alongside any admin transfers for that same device shift.

The public and signed-in confirmer forms hide Voda, and the quick submission function requires only their remaining enabled money types. Staff cannot submit Voda through an old form. The separate Telecel-to-boss remittance workflow continues to use its own reports.

**Clear all records** for the selected cashier shift also clears these admin Voda transfers, with the normal immutable snapshot. A confirmer reset scopes transfers to that confirmer and retains admin-created transfers.

The temporary setting is `balance_types.confirmer_enabled`. Migration 050 sets it to false for existing Voda/Vodafone types, and new Voda/Vodafone types receive the same setting. To restore a particular money type to confirmer forms later, update its `confirmer_enabled` value to true through the database administration workflow. No financial records need rewriting.

Verification uses isolated databases: `node --test tests/admin-voda.test.mjs tests/admin-voda-actions.test.mjs tests/admin-reconciliation.test.mjs tests/backdated-reports.test.mjs tests/report-clear.test.mjs`. It covers permissions, routing, scope, stale saves, retries, zero totals, corrections, rollback, cashier submissions, clearing and restoring confirmer entry.
