"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { businessToday } from "@/lib/format";
import { isRemittanceSlot, resolveCustomerCareSeat, slotPeriod } from "@/lib/boss-remittances";
import { amount, errorMessage, InputError, optional, required, uuid } from "@/lib/validation";

export async function submitCustomerCareMtnReport(form: FormData) {
  let summaryQuery = "";
  try {
    const admin = createAdminClient();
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

    const period = slotPeriod(rawSlot);
    const existingResult = await admin
      .from("boss_remittance_reports")
      .select("id,actor_id,staff_name,slot_seat")
      .eq("company_id", companyId)
      .eq("business_date", today)
      .eq("reporter_role", "customer_care")
      .eq("channel", "mtn")
      .eq("report_slot", rawSlot)
      .order("slot_seat", { ascending: true });
    if (existingResult.error) throw existingResult.error;

    const resolution = resolveCustomerCareSeat(
      (existingResult.data ?? []) as { id: string; actor_id: string; staff_name: string; slot_seat: number }[],
      staffId,
      rawSlot,
    );

    let reportId: string;
    if (resolution.mode === "update") {
      const updated = await admin
        .from("boss_remittance_reports")
        .update({
          staff_name: resolvedName,
          amount: sentAmount,
          notes,
          updated_at: new Date().toISOString(),
        })
        .eq("id", resolution.rowId)
        .select("id")
        .single();
      if (updated.error) throw updated.error;
      reportId = updated.data.id;
    } else {
      const inserted = await admin
        .from("boss_remittance_reports")
        .insert({
          company_id: companyId,
          actor_id: staffId,
          reporter_role: "customer_care",
          channel: "mtn",
          business_date: today,
          period,
          report_slot: rawSlot,
          slot_seat: resolution.seat,
          staff_name: resolvedName,
          amount: sentAmount,
          notes,
        })
        .select("id")
        .single();
      if (inserted.error) throw inserted.error;
      reportId = inserted.data.id;
    }

    await admin.from("audit_events").insert({
      company_id: companyId,
      actor_id: staffId,
      affected_actor_id: staffId,
      action: "customer_care.mtn_reported",
      subject_id: reportId,
      details: {
        actor_name: resolvedName,
        business_date: today,
        period,
        report_slot: rawSlot,
        slot_seat: resolution.seat,
        channel: "mtn",
        amount: sentAmount,
        notes,
      },
    });

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/customer-care");
    revalidatePath("/customer-care");
    summaryQuery = `submitted=1&staff=${encodeURIComponent(resolvedName)}&slot=${encodeURIComponent(rawSlot)}&seat=${resolution.seat}`;
  } catch (error) {
    redirect(`/customer-care?error=${encodeURIComponent(errorMessage(error))}`);
  }
  redirect(`/customer-care?${summaryQuery}`);
}
