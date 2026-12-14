import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (
  !url ||
  !key ||
  process.env.ALLOW_DEMO_SEED !== "true" ||
  !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(url)
) {
  throw new Error(
    "Demo seed is limited to a local Supabase instance with ALLOW_DEMO_SEED=true",
  );
}
const db = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const check = (error) => {
  if (error) throw error;
};
for (const name of ["Harbor Demo Co", "Northwind Demo Ltd"]) {
  const email = `admin-${randomBytes(4).toString("hex")}@example.test`;
  const { data: user, error: userError } = await db.auth.admin.createUser({
    email,
    password: randomBytes(20).toString("base64url"),
    email_confirm: true,
  });
  check(userError);
  const { data: company, error: companyError } = await db
    .from("companies")
    .insert({
      name,
      contact_email: email,
      subscription_status: "active",
      subscription_starts_on: "2026-01-01",
      subscription_ends_on: "2027-12-31",
    })
    .select("id")
    .single();
  check(companyError);
  check(
    (
      await db
        .from("profiles")
        .insert({
          id: user.user.id,
          company_id: company.id,
          full_name: `${name} Admin`,
          email,
          role: "company_admin",
        })
    ).error,
  );
  async function demoStaff(role) {
    const staffEmail = `${role}-${randomBytes(4).toString("hex")}@example.test`;
    const { data: staff, error: staffError } = await db.auth.admin.createUser({
      email: staffEmail,
      password: randomBytes(20).toString("base64url"),
      email_confirm: true,
    });
    check(staffError);
    check(
      (
        await db
          .from("profiles")
          .insert({
            id: staff.user.id,
            company_id: company.id,
            full_name: `Demo ${role}`,
            email: staffEmail,
            role,
          })
      ).error,
    );
    return staff.user.id;
  }
  const confirmer = await demoStaff("confirmer");
  const cashier = await demoStaff("cashier");
  const { data: type, error: typeError } = await db
    .from("balance_types")
    .insert({ company_id: company.id, name: "Demo Naira" })
    .select("id")
    .single();
  check(typeError);
  const { data: funding, error: fundingError } = await db
    .from("fundings")
    .insert({
      company_id: company.id,
      confirmer_id: confirmer,
      balance_type_id: type.id,
      business_date: "2026-12-14",
      amount: "1250.00",
      reference: "FAKE-001",
      notes: "Fictitious demo amount",
      created_by: user.user.id,
    })
    .select("id")
    .single();
  check(fundingError);
  check(
    (
      await db
        .from("receipts")
        .insert({
          company_id: company.id,
          funding_id: funding.id,
          balance_type_id: type.id,
          business_date: "2026-12-14",
          amount: "1240.00",
          reference: "FAKE-RECEIPT",
          notes: "Fictitious mismatch for review",
          created_by: confirmer,
        })
    ).error,
  );
  check(
    (
      await db
        .from("allocations")
        .insert({
          company_id: company.id,
          cashier_id: cashier,
          balance_type_id: type.id,
          business_date: "2026-12-14",
          amount: "300.00",
          reference: "FAKE-ALLOC",
          notes: "Fictitious pending acknowledgement",
          created_by: confirmer,
        })
    ).error,
  );
  console.log(`Seeded fictitious company: ${name} (${company.id})`);
}
