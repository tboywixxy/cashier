import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishable = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (
  !url ||
  !publishable ||
  !secret ||
  process.env.ALLOW_LIVE_TEST !== "true" ||
  !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(url)
) {
  throw new Error(
    "Live test requires a local Supabase instance and ALLOW_LIVE_TEST=true",
  );
}
const root = createClient(url, secret, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const check = (result) => {
  if (result.error) throw result.error;
  return result.data;
};
const suffix = randomBytes(5).toString("hex");
async function company(name) {
  return check(
    await root
      .from("companies")
      .insert({
        name: `${name} ${suffix}`,
        contact_email: `${name.toLowerCase()}@example.test`,
        subscription_status: "active",
        subscription_starts_on: "2026-01-01",
        subscription_ends_on: "2027-12-31",
      })
      .select("id")
      .single(),
  ).id;
}
async function account(role, companyId, label) {
  const email = `${label}-${suffix}@example.test`,
    password = `Demo-${randomBytes(20).toString("base64url")}`;
  const user = check(
    await root.auth.admin.createUser({ email, password, email_confirm: true }),
  ).user;
  check(
    await root
      .from("profiles")
      .insert({
        id: user.id,
        company_id: companyId,
        full_name: `Test ${label}`,
        email,
        role,
      }),
  );
  const client = createClient(url, publishable, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  check(await client.auth.signInWithPassword({ email, password }));
  return { id: user.id, client };
}
const a = await company("Alpha Demo"),
  b = await company("Beta Demo");
const platform = await account("platform_admin", null, "platform");
const adminA = await account("company_admin", a, "admina");
const adminB = await account("company_admin", b, "adminb");
const confirmerA = await account("confirmer", a, "confirm-a");
const confirmerB = await account("confirmer", b, "confirm-b");
const cashierA = await account("cashier", a, "cashier-a");
const cashierA2 = await account("cashier", a, "cashier-a2");
const cashierB = await account("cashier", b, "cashier-b");
const typeA = check(
  await root
    .from("balance_types")
    .insert({ company_id: a, name: "Demo Naira" })
    .select("id")
    .single(),
).id;
const typeB = check(
  await root
    .from("balance_types")
    .insert({ company_id: b, name: "Demo Naira" })
    .select("id")
    .single(),
).id;

const funding = check(
  await adminA.client
    .from("fundings")
    .insert({
      company_id: a,
      confirmer_id: confirmerA.id,
      balance_type_id: typeA,
      business_date: "2026-12-14",
      amount: "100.00",
      reference: "TEST",
      created_by: adminA.id,
    })
    .select("id")
    .single(),
).id;
const foreignFunding = check(
  await root
    .from("fundings")
    .insert({
      company_id: b,
      confirmer_id: confirmerB.id,
      balance_type_id: typeB,
      business_date: "2026-12-14",
      amount: "50.00",
      created_by: adminB.id,
    })
    .select("id")
    .single(),
);
assert.equal(
  (await platform.client.from("fundings").select("id")).data?.length,
  0,
  "platform must see no funding",
);
assert.equal(
  (await platform.client.from("fundings").select("id").eq("id", funding)).data
    ?.length,
  0,
  "platform cannot query known ID",
);
assert.equal(
  (
    await adminA.client
      .from("fundings")
      .select("id")
      .eq("id", foreignFunding.id)
  ).data?.length,
  0,
  "company A cannot read company B",
);
assert.ok(
  (
    await adminA.client
      .from("fundings")
      .insert({
        company_id: b,
        confirmer_id: confirmerA.id,
        balance_type_id: typeB,
        business_date: "2026-12-14",
        amount: "1.00",
        created_by: adminA.id,
      })
  ).error,
  "company A cannot write company B",
);
assert.equal(
  (await cashierA.client.from("fundings").select("id")).data?.length,
  0,
  "cashier cannot see funding",
);

check(await adminA.client.rpc("admin_set_confirmer_initial_balance", { p_confirmer: confirmerA.id, p_type: typeA, p_amount: "0.00" }));
const beforeReceipt = check(await confirmerA.client.rpc("confirmer_available")).find((item) => item.balance_type_id === typeA);
assert.equal(beforeReceipt.available, "0.00", "pending funding is not available");
check(await confirmerA.client.rpc("transfer_answer", { p_kind: "funding", p_id: funding, p_amount: "100.00", p_status: "confirmed", p_reason: "" }));
const afterReceipt = check(await confirmerA.client.rpc("confirmer_available")).find((item) => item.balance_type_id === typeA);
assert.equal(afterReceipt.available, "100.00", "confirmed funding increases availability");
assert.ok((await confirmerA.client.rpc("transfer_answer", { p_kind: "funding", p_id: funding, p_amount: "100.00", p_status: "confirmed", p_reason: "" })).error, "duplicate confirmation is rejected");
const device = check(await adminA.client.rpc("add_device", { p_name: `Test device ${suffix}` }));
const assignment = check(await adminA.client.rpc("set_device_shift_assignment", { p_device: device, p_cashier: cashierA.id, p_period: "morning" }));
const allocation = check(await confirmerA.client.rpc("record_assigned_allocation_v2", {
  p_request: randomUUID(),
  p_assignment: assignment,
  p_date: "2026-12-14",
  p_sent_local: null,
  p_type: typeA,
  p_amount: "20.00",
  p_reference: "",
  p_notes: "",
}));
const shift = check(await cashierA.client.from("allocations").select("device_shift_id").eq("id", allocation).single()).device_shift_id;
check(await cashierA.client.rpc("open_device_shift", { p_shift: shift, p_balances: [{ balance_type_id: typeA, amount: "0.00" }] }));
const differingClose = [{ balance_type_id: typeA, reported_amount: "20.00", closing_amount: "1.00" }];
assert.ok((await cashierA.client.rpc("submit_device_shift", { p_shift: shift, p_lines: null, p_notes: "" })).error, "null shift report is rejected");
assert.ok((await cashierA.client.rpc("submit_device_shift", { p_shift: shift, p_lines: differingClose, p_notes: "" })).error, "pending receipt blocks closing");
assert.equal(check(await cashierA.client.from("device_shifts").select("status").eq("id", shift).single()).status, "open");
assert.equal(
  (await cashierA2.client.from("allocations").select("id").eq("id", allocation))
    .data?.length,
  0,
  "cashier A2 cannot see cashier A allocation",
);
assert.equal(
  (await cashierB.client.from("allocations").select("id").eq("id", allocation))
    .data?.length,
  0,
  "other company cashier cannot see allocation",
);
assert.equal(check(await confirmerA.client.rpc("confirmer_available")).find((item) => item.balance_type_id === typeA).available, "80.00", "pending allocation reserves funds");
assert.ok((await cashierA2.client.rpc("transfer_answer", { p_kind: "allocation", p_id: allocation, p_amount: "20.00", p_status: "confirmed", p_reason: "" })).error, "only intended cashier can confirm");
check(await cashierA.client.rpc("transfer_answer", { p_kind: "allocation", p_id: allocation, p_amount: "20.00", p_status: "disputed", p_reason: "Fictitious problem" }));
assert.equal(check(await confirmerA.client.rpc("confirmer_available")).find((item) => item.balance_type_id === typeA).available, "80.00", "disputed allocation remains reserved");
const dispute = check(await adminA.client.from("transfer_responses").select("id").eq("allocation_id", allocation).single()).id;
check(await adminA.client.rpc("review_transfer_problem", { p_response: dispute, p_note: "Reviewed test problem" }));
check(await cashierA.client.rpc("transfer_answer", { p_kind: "allocation", p_id: allocation, p_amount: "20.00", p_status: "confirmed", p_reason: "" }));
assert.ok((await cashierA.client.rpc("transfer_answer", { p_kind: "allocation", p_id: allocation, p_amount: "20.00", p_status: "confirmed", p_reason: "" })).error, "duplicate confirmation is rejected");
check(await cashierA.client.rpc("submit_device_shift", { p_shift: shift, p_lines: differingClose, p_notes: "Test shift" }));
const differingReviews = { [typeA]: { opening: "0.00", received: "20.00", reported: "20.00", expected: "0.00", actual: "1.00", note: "" } };
assert.ok((await adminA.client.rpc("review_device_shift_v2", { p_shift: shift, p_note: "", p_reviews: differingReviews, p_exclusions_ack: false })).error, "a closing difference requires a review note");
differingReviews[typeA].note = "Count checked in isolated test";
check(await adminA.client.rpc("review_device_shift_v2", { p_shift: shift, p_note: "", p_reviews: differingReviews, p_exclusions_ack: false }));
assert.equal(check(await adminA.client.from("device_shifts").select("status").eq("id", shift).single()).status, "closed");
const matchingShift = check(await cashierA.client.rpc("ensure_assigned_device_shift", { p_assignment: assignment, p_date: "2026-12-15" }));
check(await cashierA.client.rpc("open_device_shift", { p_shift: matchingShift, p_balances: [{ balance_type_id: typeA, amount: "0.00" }] }));
check(await cashierA.client.rpc("submit_device_shift", { p_shift: matchingShift, p_lines: [{ balance_type_id: typeA, reported_amount: "0.00", closing_amount: "0.00" }], p_notes: "Matching test" }));
check(await adminA.client.rpc("review_device_shift_v2", { p_shift: matchingShift, p_note: "", p_reviews: { [typeA]: { opening: "0.00", received: "0.00", reported: "0.00", expected: "0.00", actual: "0.00", note: "" } }, p_exclusions_ack: false }));
assert.equal(check(await adminA.client.from("device_shift_balances_app").select("expected_closing,actual_closing").eq("shift_id", matchingShift).eq("balance_type_id", typeA).single()).expected_closing, "0.00");
const beforeExclusion = check(await confirmerA.client.rpc("confirmer_available")).find((item) => item.balance_type_id === typeA).available;
check(await adminA.client.rpc("set_reconciliation_exclusion", { p_kind: "funding", p_id: funding, p_excluded: true, p_reason: "Isolated test transfer" }));
check(await adminA.client.rpc("set_reconciliation_exclusion", { p_kind: "allocation", p_id: allocation, p_excluded: true, p_reason: "Isolated test transfer" }));
assert.equal(check(await confirmerA.client.rpc("confirmer_available")).find((item) => item.balance_type_id === typeA).available, beforeExclusion, "reconciliation exclusions do not change operational funds");
const cleanLedger = check(await adminA.client.rpc("reconciliation_confirmer_balances", { p_date: "2026-12-14" })).find((item) => item.balance_type_id === typeA && item.confirmer_id === confirmerA.id);
assert.equal(Number(cleanLedger.received), 0);
assert.equal(Number(cleanLedger.allocated), 0);
const report = check(
  await cashierA.client.rpc("submit_daily_report", {
    p_date: "2026-12-14",
    p_period: "morning",
    p_notes: "Test morning report",
    p_lines: [{ balance_type_id: typeA, amount: "20.00" }],
  }),
);
assert.ok(report, "morning report saved");
assert.equal(
  (
    await cashierA2.client
      .from("daily_reports")
      .select("id")
      .eq("business_date", "2026-12-14")
  ).data?.length,
  0,
  "second cashier report is missing",
);
assert.equal(
  (await cashierA2.client.from("daily_reports").select("id").eq("id", report))
    .data?.length,
  0,
  "cashier A2 cannot see cashier A report",
);
assert.ok(
  (
    await cashierA.client
      .from("report_lines")
      .insert({
        company_id: a,
        report_id: report,
        balance_type_id: typeA,
        amount: "30.00",
      })
  ).error,
  "submitted report cannot gain lines",
);
await adminA.client
  .from("fundings")
  .update({ amount: "101.00" })
  .eq("id", funding);
assert.equal(
  check(
    await adminA.client
      .from("fundings_app")
      .select("amount")
      .eq("id", funding)
      .single(),
  ).amount,
  "100.00",
  "funding cannot be overwritten",
);
assert.ok((await adminA.client.from("corrections").insert({ company_id: a, target_kind: "funding", target_id: funding, original_amount: "0", corrected_amount: "110.00", reason: "Confirmed transfer cannot change", author_id: adminA.id })).error, "confirmed funding cannot be changed");
assert.equal(
  (await platform.client.from("corrections").select("id")).data?.length,
  0,
  "platform cannot see corrections",
);

// Invitation exists only in Auth until a role-checked app action adds its profile.
const invite = await root.auth.admin.inviteUserByEmail(
  `invite-${suffix}@example.test`,
);
assert.equal(invite.error, null, "invitation API should succeed");
check(
  await root.from("profiles").update({ active: false }).eq("id", cashierA.id),
);
assert.equal(
  (await cashierA.client.from("allocations").select("id")).data?.length,
  0,
  "deactivated cashier loses access",
);
check(
  await root.from("profiles").update({ active: true }).eq("id", cashierA.id),
);
assert.equal(
  (await cashierA.client.from("allocations").select("id")).data?.length,
  1,
  "reactivated cashier regains access",
);

// Exercise two independent transactions against one available balance. This script
// is restricted above to an explicitly enabled local Supabase instance.
const concurrencyType = check(await root.from("balance_types").insert({ company_id: a, name: `Concurrent test ${suffix}` }).select("id").single()).id;
check(await adminA.client.rpc("admin_set_confirmer_initial_balance", { p_confirmer: confirmerA.id, p_type: concurrencyType, p_amount: "100.00" }));
const competingAllocation = () => confirmerA.client.rpc("record_assigned_allocation_v2", {
  p_request: randomUUID(), p_assignment: assignment, p_date: "2026-12-17", p_sent_local: null,
  p_type: concurrencyType, p_amount: "60.00", p_reference: "CONCURRENT-TEST", p_notes: "Isolated local test",
});
const concurrentResults = await Promise.all([competingAllocation(), competingAllocation()]);
assert.equal(concurrentResults.filter(result => !result.error).length, 1, "only one competing allocation succeeds");
assert.equal(check(await confirmerA.client.rpc("confirmer_available")).find(item => item.balance_type_id === concurrencyType).available, "40.00");

check(
  await platform.client.rpc("set_subscription", {
    p_company_id: a,
    p_status: "expired",
    p_starts_on: "2026-01-01",
    p_ends_on: "2026-12-13",
    p_note: "Integration test",
  }),
);
assert.ok(
  (
    await adminA.client
      .from("fundings")
      .insert({
        company_id: a,
        confirmer_id: confirmerA.id,
        balance_type_id: typeA,
        business_date: "2026-12-14",
        amount: "1.00",
        created_by: adminA.id,
      })
  ).error,
  "expired company cannot add entries",
);
assert.equal(
  (await adminA.client.from("fundings").select("id").eq("id", funding)).data
    ?.length,
  1,
  "expired company can read history",
);
assert.ok((await adminA.client.from("transfer_responses").select("id").eq("funding_id", funding)).data?.length, "admin sees funding confirmation");
console.log(
  "Live RLS and workflow checks passed for four roles and two companies.",
);
