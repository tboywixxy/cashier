"use server";

import { reportDate, reportDateQuery } from "@/lib/report-date";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { businessToday } from "@/lib/format";
import { isRemittanceSlot } from "@/lib/boss-remittances";
import { amount, errorMessage, InputError, optional, required, uuid } from "@/lib/validation";

export async function submitCustomerCareMtnReport(form: FormData) {
  let summaryQuery = "";
  try {
    const admin = createAdminClient();
    const resetId = form.get("reset_id") ? uuid(form.get("reset_id"), "resubmission") : null;
    const companyId = uuid(form.get("company_id"), "company");
    const staffName = required(form.get("staff_name"), "Your name", 120);
    const rawSlot = required(form.get("report_slot"), "Report time", 10).toLowerCase();
    if (!isRemittanceSlot(rawSlot)) {
      throw new InputError("Choose 12pm, 5pm, or 5am.");
    }
    const sentAmount = amount(form.get("amount"), true);
    const notes = optional(form.get("notes"), 500);
    const rawCode = required(form.get("passcode"), "Passcode", 20).trim();

    const [companyResult, staffResult] = await Promise.all([
      admin.from("companies").select("id,name,timezone").eq("id", companyId).maybeSingle(),
      admin.from("profiles").select("id,full_name,active").eq("company_id", companyId).eq("role", "customer_care"),
    ]);
    if (companyResult.error) throw companyResult.error;
    if (staffResult.error) throw staffResult.error;

    const company = companyResult.data;
    if (!company) throw new InputError("Company not found.");

    const today = businessToday(company.timezone);
    const selectedDate = reportDate(form.get("business_date"), today);
    const dayPadded = today.slice(8, 10);
    const dayShort = String(Number(dayPadded));
    if (rawCode !== dayShort && rawCode !== dayPadded) {
      throw new InputError("Invalid passcode.");
    }

    // Reuse existing customer_care profile matching this name (case-insensitive), or create a non-login profile.
    const normalized = staffName.trim().toLowerCase();
    const matchedProfile = (staffResult.data ?? []).find(
      (person) => person.full_name.trim().toLowerCase() === normalized,
    );
    let staffId: string;
    let resolvedName = staffName.trim();
    if (matchedProfile) {
      staffId = matchedProfile.id;
      resolvedName = matchedProfile.full_name;
      if (!matchedProfile.active) {
        const reactivate = await admin.from("profiles").update({ active: true }).eq("id", staffId);
        if (reactivate.error) throw reactivate.error;
      }
    } else {
      const placeholderEmail = `customercare.${crypto.randomUUID()}@no-login.local`;
      const created = await admin.auth.admin.createUser({
        email: placeholderEmail,
        email_confirm: true,
      });
      if (created.error || !created.data.user) {
        throw created.error ?? new Error("Could not register Customer Care name.");
      }
      const profileInsert = await admin.from("profiles").insert({
        id: created.data.user.id,
        company_id: companyId,
        full_name: resolvedName,
        email: placeholderEmail,
        role: "customer_care",
        active: true,
      });
      if (profileInsert.error) {
        await admin.auth.admin.deleteUser(created.data.user.id);
        throw profileInsert.error;
      }
      staffId = created.data.user.id;
    }

    const submission = await admin.rpc("submit_quick_remittance", {
      p_company: companyId, p_actor: staffId, p_stage: "customer-care",
      p_slot: rawSlot, p_amount: sentAmount, p_notes: notes, p_clear: resetId, p_date: selectedDate,
    });
    if (submission.error) throw submission.error;

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/customer-care");
    revalidatePath("/customer-care");
    summaryQuery = `submitted=1&staff=${encodeURIComponent(resolvedName)}&slot=${encodeURIComponent(rawSlot)}&seat=${submission.data}`;
    summaryQuery += `&date=${selectedDate}`;
    if (resetId) summaryQuery += `&reset=${resetId}`;
  } catch (error) {
    const retryReset = String(form.get("reset_id") ?? "");
    const retryQuery = /^[0-9a-f-]{36}$/i.test(retryReset) ? `&reset=${retryReset}` : "";
    redirect(`/customer-care?error=${encodeURIComponent(errorMessage(error))}${retryQuery}${reportDateQuery(form)}`);
  }
  redirect(`/customer-care?${summaryQuery}`);
}
