"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireActor } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { getDeletionState } from "@/lib/account-deletion";
import { getAuthRedirectUrl } from "@/lib/app-url.mjs";
import { businessToday } from "@/lib/format";
import { cashierAllocationTotals } from "@/lib/cashier-allocations";
import { cents } from "@/lib/money.mjs";
import { preserveTransferFilters } from "@/lib/admin-transfer-filter.mjs";
import {
  amount,
  date,
  email,
  errorMessage,
  InputError,
  optional,
  required,
  uuid,
} from "@/lib/validation";

async function perform(work: () => Promise<void>, destination = "/dashboard", allocationRequest?: FormDataEntryValue | null) {
  try {
    await work();
  } catch (error) {
    const details = error && typeof error === "object" ? error as { name?: unknown; code?: unknown; message?: unknown; details?: unknown; hint?: unknown } : null;
    console.error("Dashboard action failed", details ? {
      name: details.name,
      code: details.code,
      message: details.message,
      details: details.details,
      hint: details.hint,
    } : error);
    const message = errorMessage(error, "We couldn’t save your changes. Please try again.");
    redirect(withNotice(destination, "error", allocationRequest && message === "Connection lost. Check your internet and try again."
      ? "The transfer may have been saved, but we could not confirm it. Check transfer history before retrying with the same details."
      : message));
  }
  // A cache refresh failure cannot undo a completed database transaction.
  if (allocationRequest) {
    try { revalidatePath(destination.split("?")[0]); }
    catch (error) { console.error("Dashboard refresh failed after transfer was saved", error); }
  } else {
    revalidatePath(destination.split("?")[0]);
  }
  redirect(withNotice(destination, "success", allocationRequest ? "Transfer saved successfully." : "Changes saved successfully.", allocationRequest));
}
function withNotice(
  destination: string,
  kind: "error" | "success",
  message: string,
  allocationRequest?: FormDataEntryValue | null,
) {
  const url = new URL(destination, "https://dashboard.invalid");
  url.searchParams.set(kind, message);
  url.searchParams.set("notice_id", randomUUID());
  if (kind === "success" && typeof allocationRequest === "string") url.searchParams.set("allocation_saved", allocationRequest);
  return `${url.pathname}${url.search}${url.hash}`;
}
function dashboardDestination(
  value: FormDataEntryValue | null,
  fallback = "/dashboard",
) {
  if (typeof value !== "string" || value.length > 250) return fallback;
  const url = new URL(value, "https://dashboard.invalid");
  if (url.origin !== "https://dashboard.invalid") return fallback;
  const businessDate = url.searchParams.get("date");
  if (url.pathname === "/dashboard") {
    const params = new URLSearchParams();
    const tab = url.searchParams.get("tab");
    if (tab && ["allocations", "shifts", "submit", "reports", "balances", "funding", "allocate", "history", "companies", "create", "subscriptions"].includes(tab)) params.set("tab", tab);
    if (businessDate && /^\d{4}-\d{2}-\d{2}$/.test(businessDate)) params.set("date", businessDate);
    return `${url.pathname}${params.size ? `?${params}` : ""}`;
  }
  if (url.pathname === "/dashboard/shifts") {
    const params = new URLSearchParams();
    const device = url.searchParams.get("device");
    const tab = url.searchParams.get("tab");
    const shift = url.searchParams.get("shift");
    if (device && /^[0-9a-f-]{36}$/i.test(device)) params.set("device", device);
    if (tab && ["shift", "pending", "reviewed"].includes(tab)) params.set("tab", tab);
    if (businessDate && /^\d{4}-\d{2}-\d{2}$/.test(businessDate)) params.set("date", businessDate);
    if (shift === "morning" || shift === "night") params.set("shift", shift);
    return `${url.pathname}${params.size ? `?${params}` : ""}`;
  }
  if (url.pathname === "/dashboard/operations") {
    const params = new URLSearchParams();
    const tab = url.searchParams.get("tab");
    const operationsTab = ["allocations", "ledger", "receipts"].includes(tab ?? "") ? "transfers" : ["reconciliation", "movement"].includes(tab ?? "") ? "balances" : tab;
    if (businessDate && /^\d{4}-\d{2}-\d{2}$/.test(businessDate)) params.set("date", businessDate);
    if (operationsTab && ["shifts", "send", "transfers", "cashier-transfers", "balances"].includes(operationsTab)) params.set("tab", operationsTab);
    if (operationsTab === "transfers" || operationsTab === "cashier-transfers") preserveTransferFilters(url.searchParams, params);
    const shift = url.searchParams.get("shift");
    if (tab === "shifts" && (shift === "morning" || shift === "night")) params.set("shift", shift);
    return `${url.pathname}${params.size ? `?${params}` : ""}`;
  }
  if (url.pathname === "/dashboard/team" || url.pathname === "/dashboard/settings") {
    const tab = url.searchParams.get("tab");
    const allowed = url.pathname === "/dashboard/team" ? ["members", "invite"] : ["image", "types", "timezone", "exports"];
    return tab && allowed.includes(tab) ? `${url.pathname}?tab=${tab}` : url.pathname;
  }
  if (url.pathname !== "/dashboard/cashiers") return fallback;
  const cashier = url.searchParams.get("cashier");
  if (
    !businessDate ||
    !/^\d{4}-\d{2}-\d{2}$/.test(businessDate) ||
    !cashier ||
    !/^[0-9a-f-]{36}$/i.test(cashier)
  )
    return url.pathname;
  const tab = url.searchParams.get("tab");
  return `${url.pathname}?date=${businessDate}&cashier=${cashier}${tab && ["reports", "allocations"].includes(tab) ? `&tab=${tab}` : ""}`;
}
function fail(error: { message: string } | null) {
  if (error) throw error;
}

export async function setReconciliationExclusion(form: FormData) {
  const destination = dashboardDestination(form.get("return_to"), "/dashboard/operations?tab=transfers");
  await perform(async () => {
    const { supabase } = await requireActor(["company_admin"]);
    const kind = required(form.get("kind"), "Transfer type", 20);
    if (kind !== "funding" && kind !== "allocation") throw new Error("Invalid transfer type");
    const excluded = form.get("excluded");
    if (excluded !== "true" && excluded !== "false") throw new Error("Invalid reconciliation status");
    fail((await supabase.rpc("set_reconciliation_exclusion", {
      p_kind: kind, p_id: uuid(form.get("transfer_id"), "transfer"),
      p_excluded: excluded === "true", p_reason: required(form.get("reason"), "Reason", 500),
    })).error);
  }, destination);
}

export async function updateAdminProfile(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["company_admin", "platform_admin"]);
    const fullName = required(form.get("full_name"), "Full name", 120);
    if (fullName.length < 2) throw new InputError("Full name must have at least 2 characters.");
    fail((await supabase.rpc("update_admin_profile", { p_full_name: fullName })).error);
  }, "/dashboard/profile");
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
    const redirectTo = getAuthRedirectUrl();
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
        redirectTo,
      });
    if (inviteError || !invite.user) {
      await admin.from("companies").delete().eq("id", company.id);
      throw inviteError ?? new Error("Invitation failed");
    }
    const { error: profileError } = await admin.from("profiles").insert({
      id: invite.user.id,
      company_id: company.id,
      full_name: firstAdminName,
      email: firstAdminEmail,
      role: "company_admin",
    });
    if (profileError) {
      await admin.auth.admin.deleteUser(invite.user.id);
      await admin.from("companies").delete().eq("id", company.id);
      throw profileError;
    }
    fail(
      (
        await admin.from("subscription_events").insert({
          company_id: company.id,
          actor_id: actor.id,
          old_status: "trial",
          new_status: "active",
          new_ends_on: ends,
          note: "Company created",
        })
      ).error,
    );
    await admin.from("audit_events").insert({
      company_id: null,
      actor_id: actor.id,
      action: "company.created",
      subject_id: company.id,
      details: { name, actor_name: actor.full_name },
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
  }, "/dashboard?tab=subscriptions");
}

export async function inviteStaff(form: FormData) {
  await perform(async () => {
    const { actor, supabase } = await requireActor(["company_admin"]);
    const role = required(form.get("role"), "Role", 20);
    if (!["company_admin", "confirmer", "cashier"].includes(role))
      throw new Error("Invalid staff role");
    const staffEmail = email(form.get("email"));
    const name = required(form.get("full_name"), "Name", 120);
    const redirectTo = getAuthRedirectUrl();
    const admin = createAdminClient();
    const deletion = await getDeletionState(supabase);
    let existingQuery = admin.from("profiles").select("id").eq("company_id", actor.company_id).eq("email", staffEmail);
    if (deletion) existingQuery = existingQuery.is("auth_deleted_at", null);
    const { data: existing, error: existingError } = await existingQuery.maybeSingle();
    fail(existingError);
    if (existing) throw new InputError("This person is already on your team.");
    const { error: historyError } = await admin.from("audit_events").select("affected_actor_id").limit(1);
    if (historyError) throw new InputError("Team setup is incomplete. Ask the project owner to apply the activity database update.");
    const { data, error } = await admin.auth.admin.inviteUserByEmail(
      staffEmail,
      { redirectTo },
    );
    fail(error);
    if (!data.user) throw new Error("Invitation failed");
    const { error: profileError } = await admin.from("profiles").insert({
      id: data.user.id,
      company_id: actor.company_id,
      full_name: name,
      email: staffEmail,
      role,
    });
    if (profileError) {
      await admin.auth.admin.deleteUser(data.user.id);
      throw profileError;
    }
    const { error: auditError } = await admin.from("audit_events").insert({
      company_id: actor.company_id,
      actor_id: actor.id,
      affected_actor_id: data.user.id,
      action: "staff.invited",
      subject_id: data.user.id,
      details: { role, email: staffEmail, affected_name: name, actor_name: actor.full_name },
    });
    if (auditError) console.error("Staff invitation activity could not be recorded", auditError);
  }, "/dashboard/team?tab=invite");
}

export type TestInviteState = { link: string | null; error: string | null };

export async function createTestInviteLink(
  _previous: TestInviteState,
  form: FormData,
): Promise<TestInviteState> {
  const { actor, supabase } = await requireActor(["company_admin"]);
  if (process.env.NODE_ENV !== "development")
    return { link: null, error: "Test links are available only while running the app locally." };

  try {
    const role = required(form.get("role"), "Role", 20);
    if (!["company_admin", "confirmer", "cashier"].includes(role))
      throw new Error("Invalid staff role");
    const staffEmail = email(form.get("email"));
    const name = required(form.get("full_name"), "Name", 120);
    const redirectTo = getAuthRedirectUrl();
    const admin = createAdminClient();
    const deletion = await getDeletionState(supabase);
    let existingQuery = admin.from("profiles").select("id").eq("company_id", actor.company_id).eq("email", staffEmail);
    if (deletion) existingQuery = existingQuery.is("auth_deleted_at", null);
    const { data: existing, error: existingError } = await existingQuery.maybeSingle();
    fail(existingError);
    if (existing) throw new InputError("This person is already on your team.");
    const { error: historyError } = await admin.from("audit_events").select("affected_actor_id").limit(1);
    if (historyError) throw new InputError("Team setup is incomplete. Ask the project owner to apply the activity database update.");

    const { data, error } = await admin.auth.admin.generateLink({
      type: "invite",
      email: staffEmail,
      options: { redirectTo },
    });
    fail(error);
    if (!data.user || !data.properties.hashed_token)
      throw new Error("The test invitation could not be created");

    const { error: profileError } = await admin.from("profiles").insert({
      id: data.user.id,
      company_id: actor.company_id,
      full_name: name,
      email: staffEmail,
      role,
    });
    if (profileError) {
      await admin.auth.admin.deleteUser(data.user.id);
      throw profileError;
    }
    const { error: auditError } = await admin.from("audit_events").insert({
      company_id: actor.company_id,
      actor_id: actor.id,
      affected_actor_id: data.user.id,
      action: "staff.invited",
      subject_id: data.user.id,
      details: { role, email: staffEmail, affected_name: name, actor_name: actor.full_name, delivery: "manual_test_link" },
    });
    if (auditError) console.error("Test invitation activity could not be recorded", auditError);

    const link = new URL(redirectTo);
    link.searchParams.set("token_hash", data.properties.hashed_token);
    link.searchParams.set("type", "invite");
    revalidatePath("/dashboard/team");
    return {
      link: link.toString(),
      error: auditError ? "The test account was created, but its invitation was not recorded in Activity. Ask the project owner to check database permissions." : null,
    };
  } catch (error) {
    console.error("Test invitation failed", error);
    return { link: null, error: errorMessage(error, "We couldn’t create the test invitation. Please try again.") };
  }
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
      .select("id,company_id,role,full_name")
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
    await admin.from("audit_events").insert({
      company_id: actor.company_id,
      actor_id: actor.id,
      affected_actor_id: id,
      action: active ? "staff.reactivated" : "staff.deactivated",
      subject_id: id,
      details: { actor_name: actor.full_name, affected_name: staff.full_name },
    });
  }, "/dashboard/team?tab=members");
}

export async function addBalanceType(form: FormData) {
  await perform(async () => {
    const { supabase, actor } = await requireActor(["company_admin"]);
    fail(
      (
        await supabase.from("balance_types").insert({
          company_id: actor.company_id,
          name: required(form.get("name"), "Balance type", 60),
        })
      ).error,
    );
  }, "/dashboard/settings?tab=types");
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
  }, "/dashboard/settings?tab=types");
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
  }, "/dashboard/settings?tab=timezone");
}

export async function detectCompanyTimezone(timezone: string) {
  const { supabase } = await requireActor(["company_admin"]);
  if (!timezone || timezone.length > 60) return;
  const { error } = await supabase.rpc("detect_company_timezone", { p_timezone: timezone });
  if (error) console.error("Company timezone detection failed", error);
  else revalidatePath("/dashboard", "layout");
}

export async function uploadCompanyLogo(form: FormData) {
  await perform(async () => {
    const { supabase, actor } = await requireActor(["company_admin"]);
    const file = form.get("logo");
    if (!(file instanceof File) || !file.size || file.size > 900000)
      throw new Error("Choose an image smaller than 900 KB");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isPng = bytes.length > 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte);
    const isJpeg = bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const isWebp = bytes.length > 12 && new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF" && new TextDecoder().decode(bytes.subarray(8, 12)) === "WEBP";
    const extension = file.type === "image/png" && isPng ? "png" : file.type === "image/jpeg" && isJpeg ? "jpg" : file.type === "image/webp" && isWebp ? "webp" : null;
    if (!extension) throw new Error("Choose a PNG, JPEG, or WebP image");
    const { data: company, error: readError } = await supabase.from("companies").select("logo_path").eq("id", actor.company_id).single();
    fail(readError);
    const path = `${actor.company_id}/${randomUUID()}.${extension}`;
    const admin = createAdminClient();
    const bucket = admin.storage.from("company-logos");
    const { error: uploadError } = await bucket.upload(path, bytes, { contentType: file.type, upsert: false });
    fail(uploadError);
    const { error: saveError } = await supabase.rpc("set_company_logo", { p_logo_path: path });
    if (saveError) {
      await bucket.remove([path]);
      throw saveError;
    }
    if (company?.logo_path) await bucket.remove([company.logo_path]);
  }, "/dashboard/settings?tab=image");
}

function sentLocal(value: FormDataEntryValue | null) {
  const text = required(value, "Date and time", 16);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) throw new Error("Invalid date and time");
  return text;
}
export async function recordFunding(form: FormData) {
  await perform(
    async () => {
      const { supabase, actor } = await requireActor(["company_admin"]);
      fail(
        (
          await supabase.from("fundings").insert({
            company_id: actor.company_id,
            confirmer_id: uuid(form.get("confirmer_id"), "confirmer"),
            balance_type_id: uuid(form.get("balance_type_id"), "balance type"),
            business_date: date(form.get("business_date")),
            sent_local: sentLocal(form.get("sent_local")),
            amount: amount(form.get("amount")),
            reference: optional(form.get("reference"), 100),
            notes: optional(form.get("notes")),
            created_by: actor.id,
          })
        ).error,
      );
    },
    dashboardDestination(form.get("return_to"), "/dashboard/operations"),
  );
}
export async function recordReceipt(form: FormData) {
  await perform(async () => {
    const { supabase, actor } = await requireActor(["confirmer"]);
    fail(
      (
        await supabase.from("receipts").insert({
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
  }, dashboardDestination(form.get("return_to"), "/dashboard?tab=funding"));
}
export async function recordAllocation(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["confirmer"]);
    fail((await supabase.rpc("record_assigned_allocation_v2", {
      p_request: uuid(form.get("request_id"), "submission"),
      p_assignment: uuid(form.get("device_shift_assignment_id"), "shift assignment"),
      p_date: date(form.get("business_date")),
      p_sent_local: sentLocal(form.get("sent_local")),
      p_type: uuid(form.get("balance_type_id"), "balance type"),
      p_amount: amount(form.get("amount")),
      p_reference: optional(form.get("reference"), 100),
      p_notes: optional(form.get("notes")),
    })).error);
  }, dashboardDestination(form.get("return_to"), "/dashboard?tab=allocate"), form.get("request_id"));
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
        await supabase.from("acknowledgements").insert({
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
export async function submitReport(_previous: { error: string | null }, form: FormData): Promise<{ error: string | null }> {
  try {
    const { supabase, actor } = await requireActor(["cashier"]);
    const period = required(form.get("period"), "Shift", 10);
    if (!["morning", "night"].includes(period)) throw new Error("Invalid period");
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
    const reportDate = date(form.get("business_date"));
    const allocated = await cashierAllocationTotals(supabase, actor.id, { throughDate: reportDate });
    if (lines.some((line) => cents(line.amount) > (allocated.get(line.balance_type_id) ?? BigInt(0)))) {
      throw new InputError("The report amount exceeds your allocated balance.");
    }
    fail(
      (
        await supabase.rpc("submit_daily_report", {
          p_date: reportDate,
          p_period: period,
          p_notes: optional(form.get("notes")),
          p_lines: lines,
        })
      ).error,
    );
  } catch (error) {
    console.error("Report submission failed", error);
    return { error: errorMessage(error, "We couldn’t submit this report. Please try again.") };
  }
  revalidatePath("/dashboard");
  redirect(withNotice(dashboardDestination(form.get("return_to")), "success", "Report submitted successfully."));
}
export async function recordBalanceSnapshot(form: FormData) {
  await perform(async () => {
    const { supabase, actor } = await requireActor(["confirmer"]);
    const period = required(form.get("period"), "Shift", 10);
    if (!["morning", "night"].includes(period)) throw new Error("Invalid period");
    const kind = required(form.get("kind"), "Balance stage", 10);
    if (!["opening", "closing"].includes(kind)) throw new Error("Invalid balance stage");
    fail((await supabase.from("balance_snapshots").insert({
      company_id: actor.company_id,
      confirmer_id: actor.id,
      business_date: date(form.get("business_date")),
      period,
      kind,
      balance_type_id: uuid(form.get("balance_type_id"), "balance type"),
      amount: amount(form.get("amount"), true),
      notes: optional(form.get("notes"), 500),
      created_by: actor.id,
    })).error);
  }, dashboardDestination(form.get("return_to")));
}

export async function correctAmount(form: FormData) {
  await perform(
    async () => {
      const { supabase, actor } = await requireActor([
        "company_admin",
        "confirmer",
        "cashier",
      ]);
      const kind = required(form.get("target_kind"), "Entry type", 20);
      if (!["funding", "receipt", "allocation", "report_line", "balance_snapshot"].includes(kind))
        throw new Error("Invalid entry type");
      const targetId = uuid(form.get("target_id"), "entry");
      if (actor.role === "cashier") {
        if (kind !== "report_line") throw new InputError("This entry cannot be edited.");
        const { data: line, error: lineError } = await supabase
          .from("report_lines_app").select("report_id").eq("id", targetId).maybeSingle();
        fail(lineError);
        if (!line) throw new InputError("This report could not be found.");
        const [{ data: report, error: reportError }, { data: company, error: companyError }] = await Promise.all([
          supabase.from("daily_reports").select("cashier_id,business_date").eq("id", line.report_id).maybeSingle(),
          supabase.from("companies").select("timezone").eq("id", actor.company_id).single(),
        ]);
        fail(reportError);
        fail(companyError);
        if (!report || !company || report.cashier_id !== actor.id || report.business_date !== businessToday(company.timezone))
          throw new InputError("This report can no longer be edited.");
      }
      fail(
        (
          await supabase.from("corrections").insert({
            company_id: actor.company_id,
            target_kind: kind,
            target_id: targetId,
            original_amount: "0",
            corrected_amount: amount(form.get("corrected_amount"), true),
            reason: required(form.get("reason"), "Reason", 500),
            author_id: actor.id,
          })
        ).error,
      );
    },
    dashboardDestination(form.get("return_to")),
  );
}

export async function createDevice(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["company_admin"]);
    fail((await supabase.rpc("add_device", { p_name: required(form.get("name"), "Device name", 80) })).error);
  }, dashboardDestination(form.get("return_to"), "/dashboard/operations?tab=shifts"));
}

export async function assignDeviceShift(form: FormData) {
  await perform(async () => {
    const period = required(form.get("period"), "Shift", 10);
    const { supabase } = await requireActor(["company_admin"]);
    if (!["morning", "night"].includes(period)) throw new Error("Invalid shift");
    fail((await supabase.rpc("set_device_shift_assignment", {
      p_device: uuid(form.get("device_id"), "device"),
      p_cashier: uuid(form.get("cashier_id"), "cashier"),
      p_period: period,
    })).error);
  }, dashboardDestination(form.get("return_to"), "/dashboard/operations?tab=shifts"));
}

export async function prepareDeviceShift(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["cashier"]);
    fail((await supabase.rpc("ensure_assigned_device_shift", {
      p_assignment: uuid(form.get("assignment_id"), "shift assignment"),
      p_date: date(form.get("business_date")),
    })).error);
  }, dashboardDestination(form.get("return_to"), "/dashboard?tab=shifts"));
}

function deviceBalanceLines(form: FormData) {
  const ids = form.getAll("type_id").map((value) => uuid(value, "balance type"));
  const values = form.getAll("line_amount");
  const reasons = form.getAll("line_reason");
  if (!ids.length || ids.length !== values.length || new Set(ids).size !== ids.length) throw new Error("Missing report amounts");
  return ids.map((balance_type_id, index) => ({ balance_type_id, amount: amount(values[index], true), reason: optional(reasons[index] ?? null, 500) }));
}
export async function openDeviceShift(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["cashier"]);
    fail((await supabase.rpc("open_device_shift", { p_shift: uuid(form.get("shift_id"), "shift"), p_balances: deviceBalanceLines(form) })).error);
  }, dashboardDestination(form.get("return_to"), "/dashboard?tab=shifts"));
}
export async function submitDeviceShift(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["cashier"]);
    const ids = form.getAll("type_id").map((value) => uuid(value, "balance type"));
    const reported = form.getAll("reported_amount");
    const closing = form.getAll("closing_amount");
    if (!ids.length || ids.length !== reported.length || ids.length !== closing.length || new Set(ids).size !== ids.length) {
      throw new InputError("Enter a reported amount and closing balance for every balance type.");
    }
    const lines = ids.map((balance_type_id, index) => ({
      balance_type_id,
      reported_amount: amount(reported[index], true),
      closing_amount: amount(closing[index], true),
    }));
    fail((await supabase.rpc("submit_device_shift", {
      p_shift: uuid(form.get("shift_id"), "shift"),
      p_lines: lines,
      p_notes: optional(form.get("notes")),
    })).error);
  }, dashboardDestination(form.get("return_to"), "/dashboard?tab=shifts"));
}
export async function submitDeviceReport(form: FormData) {
  await perform(async () => {
    const { supabase, actor } = await requireActor(["cashier"]);
    const shiftId = uuid(form.get("shift_id"), "shift");
    const lines = form.getAll("line_label").map((value, index) => ({ label: required(value, "Report label", 80), amount: amount(form.getAll("line_amount")[index], true) }));
    const allocated = await cashierAllocationTotals(supabase, actor.id, { shiftId });
    const total = [...allocated.values()].reduce((sum, value) => sum + value, BigInt(0));
    if (lines.reduce((sum, line) => sum + cents(line.amount), BigInt(0)) > total) {
      throw new InputError("The report amount exceeds your allocated balance.");
    }
    fail((await supabase.rpc("submit_device_shift_report", { p_shift: shiftId, p_lines: lines, p_notes: optional(form.get("notes")) })).error);
  }, "/dashboard?tab=shifts");
}
export async function closeDeviceShift(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["cashier"]);
    fail((await supabase.rpc("close_device_shift", { p_shift: uuid(form.get("shift_id"), "shift"), p_balances: deviceBalanceLines(form) })).error);
  }, dashboardDestination(form.get("return_to"), "/dashboard?tab=shifts"));
}
export async function reviewDeviceShift(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["company_admin"]);
    const reviews: Record<string, { expected: string | null; actual: string | null; opening: string | null; received: string | null; reported: string | null; note: string }> = {};
    for (const value of form.getAll("balance_type_id")) {
      const typeId = uuid(value, "balance type");
      if (Object.hasOwn(reviews, typeId)) throw new Error("Duplicate balance type");
      reviews[typeId] = {
        expected: optional(form.get(`expected_${typeId}`), 40) || null,
        actual: optional(form.get(`actual_${typeId}`), 40) || null,
        opening: optional(form.get(`opening_${typeId}`), 40) || null,
        received: optional(form.get(`received_${typeId}`), 40) || null,
        reported: optional(form.get(`reported_${typeId}`), 40) || null,
        note: optional(form.get(`review_note_${typeId}`), 500),
      };
    }
    fail((await supabase.rpc("review_device_shift_v2", { p_shift: uuid(form.get("shift_id"), "shift"), p_note: optional(form.get("note"), 500), p_reviews: reviews, p_exclusions_ack: form.get("exclusions_ack") === "yes" })).error);
  }, dashboardDestination(form.get("return_to"), "/dashboard/operations?tab=shifts"));
}

export async function correctDeviceReportLine(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["company_admin"]);
    fail((await supabase.rpc("correct_device_report_line", { p_line: uuid(form.get("line_id"), "report line"), p_amount: amount(form.get("amount"), true), p_reason: required(form.get("reason"), "Reason", 500) })).error);
  }, dashboardDestination(form.get("return_to"), "/dashboard/operations?tab=shifts"));
}

export async function setInitialBalance(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["confirmer"]);
    fail((await supabase.rpc("set_confirmer_initial_balance", { p_type: uuid(form.get("balance_type_id"), "balance type"), p_amount: amount(form.get("amount"), true) })).error);
  }, "/dashboard?tab=balances");
}
export async function answerTransfer(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["confirmer", "cashier"]);
    const kind = required(form.get("kind"), "Transfer type", 20);
    const status = required(form.get("status"), "Response", 20);
    if (!["funding", "allocation"].includes(kind) || !["confirmed", "disputed"].includes(status)) throw new Error("Invalid transfer response");
    if (status === "confirmed" && form.get("confirm_receipt") !== "yes") throw new Error("Confirm receipt before submitting");
    const reason = status === "disputed" ? required(form.get("reason"), "Problem", 500) : "";
    fail((await supabase.rpc("transfer_answer", { p_kind: kind, p_id: uuid(form.get("transfer_id"), "transfer"), p_amount: amount(form.get("displayed_amount")), p_status: status, p_reason: reason })).error);
  }, dashboardDestination(form.get("return_to")));
}
export async function reviewTransferProblem(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["company_admin"]);
    fail((await supabase.rpc("review_transfer_problem", { p_response: uuid(form.get("response_id"), "response"), p_note: required(form.get("note"), "Review note", 500) })).error);
  }, dashboardDestination(form.get("return_to"), "/dashboard/operations?tab=transfers"));
}
export async function resolveAllocationProblem(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["confirmer"]);
    fail((await supabase.rpc("resolve_allocation_problem", { p_response: uuid(form.get("response_id"), "response"), p_amount: amount(form.get("corrected_amount")), p_note: required(form.get("reason"), "Resolution reason", 500) })).error);
  }, dashboardDestination(form.get("return_to"), "/dashboard?tab=history"));
}

export async function correctInitialBalance(form: FormData) {
  await perform(async () => {
    const { supabase } = await requireActor(["company_admin"]);
    fail((await supabase.rpc("correct_confirmer_initial", { p_initial: uuid(form.get("initial_id"), "initial balance"), p_amount: amount(form.get("amount"), true), p_reason: required(form.get("reason"), "Reason", 500) })).error);
  }, dashboardDestination(form.get("return_to"), "/dashboard/operations?tab=balances"));
}
