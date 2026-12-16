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
];

let missing = false;
for (const [name, request] of checks) {
  const result = await request;
  const ready = !result.error;
  console.log(`${name}: ${ready ? "ready" : "missing"}`);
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
