import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("Fill in the Supabase settings in .env.local first.");

const db = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const expectedCashier = process.argv[2];
if (expectedCashier && !/^[0-9a-f-]{36}$/i.test(expectedCashier))
  throw new Error("Optional cashier ID must be a UUID.");
const checks = [
  ["Activity migration", db.from("audit_events").select("affected_actor_id").limit(1)],
  ["Confirmer balances migration", db.from("balance_snapshots").select("id").limit(1)],
  ["Company image migration", db.from("companies").select("logo_path").limit(1)],
  ["Devices migration", db.from("devices").select("id,name").limit(1)],
  ["Linked device shifts migration", db.from("device_shifts").select("id,previous_shift_id,sequence_reason").limit(1)],
  ["Standing shift assignments migration", db.from("device_shift_assignments").select("id,device_id,period,cashier_id").limit(1)],
  ["Device shift balances migration", db.from("device_shift_balances_app").select("shift_id").limit(1)],
  ["Report-line balance type", db.from("device_shift_report_lines").select("balance_type_id").limit(1)],
  ["Closing-review notes", db.from("device_shift_balances_app").select("closing_review_note,closing_reviewed_at").limit(1)],
  ["Exclusion events", db.from("reconciliation_exclusion_events").select("id,target_kind,target_id,excluded,reason").limit(1)],
  ["Admin ledger RPC", db.rpc("admin_confirmer_balances", { p_date: "2026-12-20" })],
  ["Reconciliation ledger RPC", db.rpc("reconciliation_confirmer_balances", { p_date: "2026-12-20" })],
  ["Review capability RPC", db.rpc("shift_review_capability_v3")],
  ["Shift exclusion status RPC", db.rpc("shift_exclusion_status", { p_shifts: [] })],
];

let missing = false;
for (const [name, request] of checks) {
  const result = await request;
  const ready = !result.error;
  const status = result.error?.code === "42501" ? "permission denied" : result.error?.code === "PGRST202" || result.error?.code === "PGRST205" ? "not visible in API schema cache (absence not proven)" : "check failed";
  console.log(`${name}: ${ready ? "query succeeded (role access and migration history still require verification)" : `${status} (${result.error.code}: ${result.error.message})`}`);
  if (!ready) missing = true;
}
if (!missing) {
  let correctionQuery = db
    .from("audit_events")
    .select("id", { count: "exact", head: true })
    .eq("action", "record.corrected");
  if (expectedCashier) correctionQuery = correctionQuery.eq("affected_actor_id", expectedCashier);
  const { count, error } = await correctionQuery;
  if (!error) {
    console.log(`Correction activity entries${expectedCashier ? " for selected cashier" : ""}: ${count}`);
    if (expectedCashier && !count) missing = true;
  }
}
if (missing) process.exitCode = 1;
