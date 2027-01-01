"use server";

import { reportDate, reportDateQuery } from "@/lib/report-date";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { businessToday } from "@/lib/format";
import { amount, errorMessage, InputError, required, uuid } from "@/lib/validation";

export async function submitCashierQuickReport(form: FormData) {
  let summaryQuery = "";
  try {
    const admin = createAdminClient();
    const resetId = form.get("reset_id") ? uuid(form.get("reset_id"), "resubmission") : null;
    const companyId = uuid(form.get("company_id"), "company");
    const cashierName = required(form.get("cashier_name"), "Your name", 120);
    const deviceId = uuid(form.get("device_id"), "device");
    const period = required(form.get("period"), "Shift", 20);
    if (period !== "morning" && period !== "night") {
      throw new InputError("Choose Morning or Night shift.");
    }
    const rawCode = required(form.get("passcode"), "Passcode", 20).trim();

    const [companyResult, deviceResult, typesResult, cashiersResult] = await Promise.all([
      admin.from("companies").select("id,name,timezone,subscription_status").eq("id", companyId).maybeSingle(),
      admin.from("devices").select("id,name,active").eq("id", deviceId).eq("company_id", companyId).maybeSingle(),
      admin.from("balance_types").select("id,name").eq("company_id", companyId).eq("active", true).order("name"),
      admin.from("profiles").select("id,full_name,active").eq("company_id", companyId).eq("role", "cashier"),
    ]);
    if (companyResult.error) throw companyResult.error;
    if (deviceResult.error) throw deviceResult.error;
    if (typesResult.error) throw typesResult.error;
    if (cashiersResult.error) throw cashiersResult.error;

    const company = companyResult.data;
    const device = deviceResult.data;
    const types = typesResult.data ?? [];

    if (!company) throw new InputError("Company not found.");
    if (!device || !device.active) {
      throw new InputError("Select an active device.");
    }
    if (!types.length) {
      throw new InputError("No active money types are configured.");
    }

    const today = businessToday(company.timezone);
    const selectedDate = reportDate(form.get("business_date"), today);
    const dayPadded = today.slice(8, 10);
    const dayShort = String(Number(dayPadded));
    if (rawCode !== dayShort && rawCode !== dayPadded) {
      throw new InputError("Invalid passcode.");
    }

    const lines = types.map((type) => ({
      balance_type_id: type.id,
      opening: amount(form.get(`opening:${type.id}`), true),
      received: amount(form.get(`received:${type.id}`), true),
      spent: amount(form.get(`spent:${type.id}`), true),
      remaining: amount(form.get(`remaining:${type.id}`), true),
    }));

    // Reuse an existing cashier profile matching this name (case-insensitive), or create a non-login cashier profile.
    const normalized = cashierName.trim().toLowerCase();
    const matchedProfile = (cashiersResult.data ?? []).find(
      (person) => person.full_name.trim().toLowerCase() === normalized,
    );
    let cashierId: string;
    let resolvedName = cashierName.trim();
    if (matchedProfile) {
      cashierId = matchedProfile.id;
      resolvedName = matchedProfile.full_name;
      if (!matchedProfile.active) {
        const reactivate = await admin.from("profiles").update({ active: true }).eq("id", cashierId);
        if (reactivate.error) throw reactivate.error;
      }
    } else {
      const placeholderEmail = `cashier.${crypto.randomUUID()}@no-login.local`;
      const created = await admin.auth.admin.createUser({
        email: placeholderEmail,
        email_confirm: true,
      });
      if (created.error || !created.data.user) {
        throw created.error ?? new Error("Could not register cashier name.");
      }
      const profileInsert = await admin.from("profiles").insert({
        id: created.data.user.id,
        company_id: companyId,
        full_name: resolvedName,
        email: placeholderEmail,
        role: "cashier",
        active: true,
      });
      if (profileInsert.error) {
        await admin.auth.admin.deleteUser(created.data.user.id);
        throw profileInsert.error;
      }
      cashierId = created.data.user.id;
    }

    const submission = await admin.rpc("submit_quick_cashier_report", {
      p_company: companyId, p_actor: cashierId, p_device: deviceId,
      p_period: period, p_lines: lines, p_clear: resetId, p_date: selectedDate,
    });
    if (submission.error) throw submission.error;

    revalidatePath("/dashboard");
    summaryQuery = `submitted=1&cashier=${encodeURIComponent(resolvedName)}&device=${encodeURIComponent(device.name)}&shift=${encodeURIComponent(period)}`;
    summaryQuery += `&date=${selectedDate}`;
    if (resetId) summaryQuery += `&reset=${resetId}`;
  } catch (error) {
    const retryReset = String(form.get("reset_id") ?? "");
    const retryQuery = /^[0-9a-f-]{36}$/i.test(retryReset) ? `&reset=${retryReset}` : "";
    redirect(`/cashier?error=${encodeURIComponent(errorMessage(error))}${retryQuery}${reportDateQuery(form)}`);
  }
  redirect(`/cashier?${summaryQuery}`);
}
