"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireActor } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  amount,
  date,
  email,
  errorMessage,
  optional,
  required,
  uuid,
} from "@/lib/validation";

async function perform(work: () => Promise<void>, destination = "/dashboard") {
  try {
    await work();
  } catch (error) {
    redirect(`${destination}?error=${encodeURIComponent(errorMessage(error))}`);
  }
  revalidatePath("/dashboard");
  redirect(`${destination}?success=Saved`);
}
function fail(error: { message: string } | null) {
  if (error) throw new Error(error.message);
}

export async function createCompany(form: FormData) {
  await perform(async () => {
    const { actor } = await requireActor(["platform_admin"]);
    const name = required(form.get("name"), "Company name", 120);
    const contact = email(form.get("contact_email"));
    const firstAdminEmail = email(form.get("admin_email"));
    const firstAdminName = required(form.get("admin_name"), "Admin name", 120);
    const starts = date(form.get("starts_on"));
    const ends = date(form.get("ends_on"));
    if (ends < starts)
      throw new Error("End date must be on or after start date");
    const admin = createAdminClient();
    const { data: company, error } = await admin
      .from("companies")
      .insert({
        name,
        contact_email: contact,
        subscription_status: "active",
        subscription_starts_on: starts,
        subscription_ends_on: ends,
        internal_notes: optional(form.get("internal_notes"), 2000),
      })
      .select("id")
      .single();
    fail(error);
    if (!company) throw new Error("Company was not created");
    const { data: invite, error: inviteError } =
      await admin.auth.admin.inviteUserByEmail(firstAdminEmail, {
        redirectTo: `${process.env.NEXT_PUBLIC_APP_URL}/auth/confirm`,
      });
    if (inviteError || !invite.user) {
      await admin.from("companies").delete().eq("id", company.id);
      throw new Error(inviteError?.message ?? "Invitation failed");
    }
    const { error: profileError } = await admin
      .from("profiles")
      .insert({
        id: invite.user.id,
        company_id: company.id,
        full_name: firstAdminName,
        email: firstAdminEmail,
        role: "company_admin",
      });
    if (profileError) {
      await admin.auth.admin.deleteUser(invite.user.id);
      await admin.from("companies").delete().eq("id", company.id);
      throw new Error(profileError.message);
    }
    fail(
      (
        await admin
          .from("subscription_events")
          .insert({
            company_id: company.id,
            actor_id: actor.id,
            old_status: "trial",
            new_status: "active",
            new_ends_on: ends,
            note: "Company created",
          })
      ).error,
    );
    await admin
      .from("audit_events")
      .insert({
        company_id: null,
        actor_id: actor.id,
        action: "company.created",
        subject_id: company.id,
        details: { name },
      });
    for (const typeName of ["MTN", "Naira", "Voda", "Moniepoint"])
      await admin
        .from("balance_types")
        .insert({ company_id: company.id, name: typeName });
  });
}

export async function changeSubscription(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["platform_admin"]);
    const status = required(form.get("status"), "Status", 20);
    if (!["trial", "active", "suspended", "expired"].includes(status))
      throw new Error("Invalid status");
    const { error } = await supabase.rpc("set_subscription", {
      p_company_id: uuid(form.get("company_id"), "company"),
      p_status: status,
      p_starts_on: date(form.get("starts_on")),
      p_ends_on: date(form.get("ends_on")),
      p_note: optional(form.get("note"), 500),
    });
    fail(error);
  });
}

export async function inviteStaff(form: FormData) {
  await perform(async () => {
    const { actor } = await requireActor(["company_admin"]);
    const role = required(form.get("role"), "Role", 20);
    if (!["company_admin", "confirmer", "cashier"].includes(role))
      throw new Error("Invalid staff role");
    const staffEmail = email(form.get("email"));
    const name = required(form.get("full_name"), "Name", 120);
    const admin = createAdminClient();
    const { data, error } = await admin.auth.admin.inviteUserByEmail(
      staffEmail,
      { redirectTo: `${process.env.NEXT_PUBLIC_APP_URL}/auth/confirm` },
    );
    fail(error);
    if (!data.user) throw new Error("Invitation failed");
    const { error: profileError } = await admin
      .from("profiles")
      .insert({
        id: data.user.id,
        company_id: actor.company_id,
        full_name: name,
        email: staffEmail,
        role,
      });
    if (profileError) {
      await admin.auth.admin.deleteUser(data.user.id);
      throw new Error(profileError.message);
    }
    await admin
      .from("audit_events")
      .insert({
        company_id: actor.company_id,
        actor_id: actor.id,
        action: "staff.invited",
        subject_id: data.user.id,
        details: { role, email: staffEmail },
      });
  });
}

export async function toggleStaff(form: FormData) {
  await perform(async () => {
    const { actor } = await requireActor(["company_admin"]);
    const id = uuid(form.get("staff_id"), "staff");
    const active = form.get("active") === "true";
    if (id === actor.id)
      throw new Error("You cannot deactivate your own account");
    const admin = createAdminClient();
    const { data: staff, error: readError } = await admin
      .from("profiles")
      .select("id,company_id,role")
      .eq("id", id)
      .eq("company_id", actor.company_id)
      .single();
    fail(readError);
    if (!staff || staff.role === "platform_admin")
      throw new Error("Staff member not found");
    fail(
      (
        await admin
          .from("profiles")
          .update({ active })
          .eq("id", id)
          .eq("company_id", actor.company_id)
          .select("id")
          .single()
      ).error,
    );
    await admin
      .from("audit_events")
      .insert({
        company_id: actor.company_id,
        actor_id: actor.id,
        action: active ? "staff.reactivated" : "staff.deactivated",
        subject_id: id,
      });
  });
}

export async function addBalanceType(form: FormData) {
  await perform(async () => {
    const { supabase, actor } = await requireActor(["company_admin"]);
    fail(
      (
        await supabase
          .from("balance_types")
          .insert({
            company_id: actor.company_id,
            name: required(form.get("name"), "Balance type", 60),
          })
      ).error,
    );
  });
}
export async function toggleBalanceType(form: FormData) {
  await perform(async () => {
    const { supabase, actor } = await requireActor(["company_admin"]);
    fail(
      (
        await supabase
          .from("balance_types")
          .update({ active: form.get("active") === "true" })
          .eq("id", uuid(form.get("type_id"), "balance type"))
          .eq("company_id", actor.company_id)
      ).error,
    );
  });
}
export async function setTimezone(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["company_admin"]);
    fail(
      (
        await supabase.rpc("set_company_timezone", {
          p_timezone: required(form.get("timezone"), "Timezone", 60),
        })
      ).error,
    );
  });
}

export async function recordFunding(form: FormData) {
  await perform(async () => {
    const { supabase, actor } = await requireActor(["company_admin"]);
    fail(
      (
        await supabase
          .from("fundings")
          .insert({
            company_id: actor.company_id,
            confirmer_id: uuid(form.get("confirmer_id"), "confirmer"),
            balance_type_id: uuid(form.get("balance_type_id"), "balance type"),
            business_date: date(form.get("business_date")),
            amount: amount(form.get("amount")),
            reference: optional(form.get("reference"), 100),
            notes: optional(form.get("notes")),
            created_by: actor.id,
          })
      ).error,
    );
  });
}
export async function recordReceipt(form: FormData) {
  await perform(async () => {
    const { supabase, actor } = await requireActor(["confirmer"]);
    fail(
      (
        await supabase
          .from("receipts")
          .insert({
            company_id: actor.company_id,
            funding_id: uuid(form.get("funding_id"), "funding"),
            balance_type_id: uuid(form.get("balance_type_id"), "balance type"),
            business_date: date(form.get("business_date")),
            amount: amount(form.get("amount")),
            reference: optional(form.get("reference"), 100),
            notes: optional(form.get("notes")),
            created_by: actor.id,
          })
      ).error,
    );
  });
}
export async function recordAllocation(form: FormData) {
  await perform(async () => {
    const { supabase, actor } = await requireActor(["confirmer"]);
    fail(
      (
        await supabase
          .from("allocations")
          .insert({
            company_id: actor.company_id,
            cashier_id: uuid(form.get("cashier_id"), "cashier"),
            balance_type_id: uuid(form.get("balance_type_id"), "balance type"),
            business_date: date(form.get("business_date")),
            amount: amount(form.get("amount")),
            reference: optional(form.get("reference"), 100),
            notes: optional(form.get("notes")),
            created_by: actor.id,
          })
      ).error,
    );
  });
}
export async function acknowledge(form: FormData) {
  await perform(async () => {
    const { supabase, actor } = await requireActor(["cashier"]);
    const status = required(form.get("status"), "Status", 20);
    if (!["received", "difference"].includes(status))
      throw new Error("Invalid status");
    const note = optional(form.get("note"));
    if (status === "difference" && !note)
      throw new Error("Describe the difference");
    fail(
      (
        await supabase
          .from("acknowledgements")
          .insert({
            company_id: actor.company_id,
            allocation_id: uuid(form.get("allocation_id"), "allocation"),
            cashier_id: actor.id,
            status,
            note,
          })
      ).error,
    );
  });
}
export async function submitReport(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["cashier"]);
    const period = required(form.get("period"), "Period", 10);
    if (!["morning", "night"].includes(period))
      throw new Error("Invalid period");
    const ids = form
      .getAll("type_id")
      .map((value) => uuid(value, "balance type"));
    if (!ids.length || new Set(ids).size !== ids.length)
      throw new Error("Select unique balance types");
    const values = form.getAll("line_amount");
    if (values.length !== ids.length) throw new Error("Missing report amounts");
    const lines = ids.map((balance_type_id, index) => ({
      balance_type_id,
      amount: amount(values[index], true),
    }));
    fail(
      (
        await supabase.rpc("submit_daily_report", {
          p_date: date(form.get("business_date")),
          p_period: period,
          p_notes: optional(form.get("notes")),
          p_lines: lines,
        })
      ).error,
    );
  });
}
export async function correctAmount(form: FormData) {
  await perform(async () => {
    const { supabase, actor } = await requireActor([
      "company_admin",
      "confirmer",
      "cashier",
    ]);
    const kind = required(form.get("target_kind"), "Entry type", 20);
    if (!["funding", "receipt", "allocation", "report_line"].includes(kind))
      throw new Error("Invalid entry type");
    fail(
      (
        await supabase
          .from("corrections")
          .insert({
            company_id: actor.company_id,
            target_kind: kind,
            target_id: uuid(form.get("target_id"), "entry"),
            original_amount: "0",
            corrected_amount: amount(form.get("corrected_amount"), true),
            reason: required(form.get("reason"), "Reason", 500),
            author_id: actor.id,
          })
      ).error,
    );
  });
}
