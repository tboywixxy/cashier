"use server";

import { reportDate, reportDateQuery } from "@/lib/report-date";
import { vodaRoutingError } from "@/lib/voda-routing";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { businessToday } from "@/lib/format";
import { isRemittanceSlot } from "@/lib/boss-remittances";
import { amount, errorMessage, InputError, optional, required, uuid } from "@/lib/validation";

export async function submitConfirmerQuickReport(form: FormData) {
  let summaryQuery = "";
  try {
    const admin = createAdminClient();
    const resetId = form.get("reset_id") ? uuid(form.get("reset_id"), "resubmission") : null;
    const companyId = uuid(form.get("company_id"), "company");
    const confirmerName = required(form.get("confirmer_name"), "Your name", 120);
    const period = required(form.get("period"), "Shift", 20);
    if (period !== "morning" && period !== "night") {
      throw new InputError("Choose Morning or Night shift.");
    }
    const rawCode = required(form.get("passcode"), "Passcode", 20).trim();

    const [companyResult, devicesResult, typesResult, confirmersResult] = await Promise.all([
      admin.from("companies").select("id,name,timezone").eq("id", companyId).maybeSingle(),
      admin.from("devices").select("id,name,active").eq("company_id", companyId).eq("active", true).order("name"),
      admin.from("balance_types").select("id,name").eq("company_id", companyId).eq("active", true).eq("confirmer_enabled", true).order("name"),
      admin.from("profiles").select("id,full_name,active").eq("company_id", companyId).eq("role", "confirmer"),
    ]);
    if (companyResult.error) throw companyResult.error;
    if (devicesResult.error) throw devicesResult.error;
    if (typesResult.error) throw vodaRoutingError(typesResult.error);
    if (confirmersResult.error) throw confirmersResult.error;

    const company = companyResult.data;
    const devices = devicesResult.data ?? [];
    const types = typesResult.data ?? [];

    if (!company) throw new InputError("Company not found.");
    if (!types.length) throw new InputError("No active money types are configured.");

    const today = businessToday(company.timezone);
    const selectedDate = reportDate(form.get("business_date"), today);
    const dayPadded = today.slice(8, 10);
    const dayShort = String(Number(dayPadded));
    if (rawCode !== dayShort && rawCode !== dayPadded) {
      throw new InputError("Invalid passcode.");
    }

    const reportLines = types.map((type) => ({
      balance_type_id: type.id,
      opening: amount(form.get(`opening:${type.id}`), true),
      received: amount(form.get(`received:${type.id}`), true),
      remaining: amount(form.get(`remaining:${type.id}`), true),
    }));

    const deviceTransfers: { device_id: string; balance_type_id: string; amount: string }[] = [];
    for (const device of devices) {
      for (const type of types) {
        const raw = form.get(`sent:${device.id}:${type.id}`);
        const trimmed = typeof raw === "string" ? raw.trim() : "";
        if (!trimmed) continue;
        const parsed = amount(trimmed, true);
        if (Number(parsed) > 0) {
          deviceTransfers.push({
            device_id: device.id,
            balance_type_id: type.id,
            amount: parsed,
          });
        }
      }
    }

    // Reuse existing confirmer profile matching this name (case-insensitive), or create a non-login confirmer profile.
    const normalized = confirmerName.trim().toLowerCase();
    const matchedProfile = (confirmersResult.data ?? []).find(
      (person) => person.full_name.trim().toLowerCase() === normalized,
    );
    let confirmerId: string;
    let resolvedName = confirmerName.trim();
    if (matchedProfile) {
      confirmerId = matchedProfile.id;
      resolvedName = matchedProfile.full_name;
      if (!matchedProfile.active) {
        const reactivate = await admin.from("profiles").update({ active: true }).eq("id", confirmerId);
        if (reactivate.error) throw reactivate.error;
      }
    } else {
      const placeholderEmail = `confirmer.${crypto.randomUUID()}@no-login.local`;
      const created = await admin.auth.admin.createUser({
        email: placeholderEmail,
        email_confirm: true,
      });
      if (created.error || !created.data.user) {
        throw created.error ?? new Error("Could not register confirmer name.");
      }
      const profileInsert = await admin.from("profiles").insert({
        id: created.data.user.id,
        company_id: companyId,
        full_name: resolvedName,
        email: placeholderEmail,
        role: "confirmer",
        active: true,
      });
      if (profileInsert.error) {
        await admin.auth.admin.deleteUser(created.data.user.id);
        throw profileInsert.error;
      }
      confirmerId = created.data.user.id;
    }

    const submission = await admin.rpc("submit_quick_confirmer_report", {
      p_company: companyId, p_actor: confirmerId, p_period: period,
      p_lines: reportLines, p_transfers: deviceTransfers, p_clear: resetId, p_date: selectedDate,
    });
    if (submission.error) throw submission.error;

    revalidatePath("/dashboard");
    summaryQuery = `submitted=1&confirmer=${encodeURIComponent(resolvedName)}&shift=${encodeURIComponent(period)}`;
    summaryQuery += `&date=${selectedDate}`;
    if (resetId) summaryQuery += `&reset=${resetId}`;
  } catch (error) {
    const retryReset = String(form.get("reset_id") ?? "");
    const retryQuery = /^[0-9a-f-]{36}$/i.test(retryReset) ? `&reset=${retryReset}` : "";
    redirect(`/confirmer?error=${encodeURIComponent(errorMessage(error))}${retryQuery}${reportDateQuery(form)}`);
  }
  redirect(`/confirmer?${summaryQuery}`);
}

export async function submitConfirmerTelecelReport(form: FormData) {
  let summaryQuery = "";
  try {
    const admin = createAdminClient();
    const resetId = form.get("reset_id") ? uuid(form.get("reset_id"), "resubmission") : null;
    const companyId = uuid(form.get("company_id"), "company");
    const confirmerName = required(form.get("confirmer_name"), "Your name", 120);
    const rawSlot = required(form.get("report_slot"), "Report time", 10).toLowerCase();
    if (!isRemittanceSlot(rawSlot)) {
      throw new InputError("Choose 12pm, 5pm, or 5am.");
    }
    const sentAmount = amount(form.get("amount"), true);
    const notes = optional(form.get("notes"), 500);
    const rawCode = required(form.get("passcode"), "Passcode", 20).trim();

    const [companyResult, confirmersResult] = await Promise.all([
      admin.from("companies").select("id,name,timezone").eq("id", companyId).maybeSingle(),
      admin.from("profiles").select("id,full_name,active").eq("company_id", companyId).eq("role", "confirmer"),
    ]);
    if (companyResult.error) throw companyResult.error;
    if (confirmersResult.error) throw confirmersResult.error;

    const company = companyResult.data;
    if (!company) throw new InputError("Company not found.");

    const today = businessToday(company.timezone);
    const selectedDate = reportDate(form.get("business_date"), today);
    const dayPadded = today.slice(8, 10);
    const dayShort = String(Number(dayPadded));
    if (rawCode !== dayShort && rawCode !== dayPadded) {
      throw new InputError("Invalid passcode.");
    }

    const normalized = confirmerName.trim().toLowerCase();
    const matchedProfile = (confirmersResult.data ?? []).find(
      (person) => person.full_name.trim().toLowerCase() === normalized,
    );
    let confirmerId: string;
    let resolvedName = confirmerName.trim();
    if (matchedProfile) {
      confirmerId = matchedProfile.id;
      resolvedName = matchedProfile.full_name;
      if (!matchedProfile.active) {
        const reactivate = await admin.from("profiles").update({ active: true }).eq("id", confirmerId);
        if (reactivate.error) throw reactivate.error;
      }
    } else {
      const placeholderEmail = `confirmer.${crypto.randomUUID()}@no-login.local`;
      const created = await admin.auth.admin.createUser({
        email: placeholderEmail,
        email_confirm: true,
      });
      if (created.error || !created.data.user) {
        throw created.error ?? new Error("Could not register confirmer name.");
      }
      const profileInsert = await admin.from("profiles").insert({
        id: created.data.user.id,
        company_id: companyId,
        full_name: resolvedName,
        email: placeholderEmail,
        role: "confirmer",
        active: true,
      });
      if (profileInsert.error) {
        await admin.auth.admin.deleteUser(created.data.user.id);
        throw profileInsert.error;
      }
      confirmerId = created.data.user.id;
    }

    const submission = await admin.rpc("submit_quick_remittance", {
      p_company: companyId, p_actor: confirmerId, p_stage: "telecel",
      p_slot: rawSlot, p_amount: sentAmount, p_notes: notes, p_clear: resetId, p_date: selectedDate,
    });
    if (submission.error) throw submission.error;

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/telecel");
    revalidatePath("/confirmer");
    summaryQuery = `tab=telecel&telecel_submitted=1&confirmer=${encodeURIComponent(resolvedName)}&slot=${encodeURIComponent(rawSlot)}`;
    summaryQuery += `&date=${selectedDate}`;
    if (resetId) summaryQuery += `&reset=${resetId}`;
  } catch (error) {
    const retryReset = String(form.get("reset_id") ?? "");
    const retryQuery = /^[0-9a-f-]{36}$/i.test(retryReset) ? `&reset=${retryReset}` : "";
    redirect(`/confirmer?tab=telecel&error=${encodeURIComponent(errorMessage(error))}${retryQuery}${reportDateQuery(form)}`);
  }
  redirect(`/confirmer?${summaryQuery}`);
}
