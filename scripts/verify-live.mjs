import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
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

const receipt = check(
  await confirmerA.client
    .from("receipts")
    .insert({
      company_id: a,
      funding_id: funding,
      balance_type_id: typeA,
      business_date: "2026-12-14",
      amount: "90.00",
      created_by: confirmerA.id,
    })
    .select("id")
    .single(),
).id;
const allocation = check(
  await confirmerA.client
    .from("allocations")
    .insert({
      company_id: a,
      cashier_id: cashierA.id,
      balance_type_id: typeA,
      business_date: "2026-12-14",
      amount: "20.00",
      created_by: confirmerA.id,
    })
    .select("id")
    .single(),
).id;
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
assert.equal(
  (
    await cashierA.client
      .from("acknowledgements")
      .select("id")
      .eq("allocation_id", allocation)
  ).data?.length,
  0,
  "allocation starts unacknowledged",
);
check(
  await cashierA.client
    .from("acknowledgements")
    .insert({
      company_id: a,
      allocation_id: allocation,
      cashier_id: cashierA.id,
      status: "difference",
      note: "Fictitious short receipt",
    }),
);
const report = check(
  await cashierA.client.rpc("submit_daily_report", {
    p_date: "2026-12-14",
    p_period: "morning",
    p_notes: "Test morning",
    p_lines: [{ balance_type_id: typeA, amount: "20.00" }],
  }),
);
assert.ok(report, "morning report saved");
assert.equal(
  (
    await cashierA.client
      .from("daily_reports")
      .select("id")
      .eq("period", "night")
  ).data?.length,
  0,
  "night report is missing",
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
check(
  await adminA.client
    .from("corrections")
    .insert({
      company_id: a,
      target_kind: "funding",
      target_id: funding,
      original_amount: "0",
      corrected_amount: "110.00",
      reason: "Correct test amount",
      author_id: adminA.id,
    }),
);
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
assert.ok(
  (await adminA.client.from("receipts").select("id").eq("id", receipt)).data
    ?.length,
  "admin sees mismatched receipt",
);
console.log(
  "Live RLS and workflow checks passed for four roles and two companies.",
);
