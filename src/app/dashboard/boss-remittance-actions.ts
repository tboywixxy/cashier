"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireActor } from "@/lib/auth";
import { isRemittanceSlot, slotPeriod } from "@/lib/boss-remittances";
import { createAdminClient } from "@/lib/supabase/admin";
import { amount, date, errorMessage, InputError, required } from "@/lib/validation";

function safeReturnTo(value: FormDataEntryValue | null, fallback: string) {
  const text = String(value ?? "").trim();
  return text.startsWith("/dashboard") ? text : fallback;
}

function redirectWith(path: string, key: "success" | "error", value: string): never {
  const url = new URL(path, "http://localhost");
  url.searchParams.delete("success");
  url.searchParams.delete("error");
  url.searchParams.set(key, value);
  redirect(`${url.pathname}${url.search}`);
}

export async function adminSaveBossRemittance(form: FormData) {
  const mode = String(form.get("mode") ?? "").trim();
  const fallback = mode === "customer-care" ? "/dashboard/customer-care" : "/dashboard/telecel";
  const returnTo = safeReturnTo(form.get("return_to"), fallback);

  try {
    const { actor } = await requireActor(["company_admin"]);
    if (!actor.company_id) throw new InputError("Company account required.");
    const companyId = actor.company_id;

    if (mode !== "telecel" && mode !== "customer-care") {
      throw new InputError("Invalid report type.");
    }
    const businessDate = date(form.get("business_date"));
    const rawSlot = required(form.get("report_slot"), "Time", 10).toLowerCase();
    if (!isRemittanceSlot(rawSlot)) {
      throw new InputError("Choose 12pm, 5pm, or 5am.");
    }
    const rawSeat = Number(form.get("slot_seat") ?? "1");
    const seat: 1 | 2 = mode === "telecel" ? 1 : rawSeat === 2 ? 2 : 1;
    const staffName = required(form.get("staff_name"), "Staff name", 120);
    const nextAmount = amount(form.get("amount"), true);

    const reporterRole = mode === "telecel" ? "confirmer" : "customer_care";
    const channel = mode === "telecel" ? "telecel" : "mtn";
    const period = slotPeriod(rawSlot);

    const admin = createAdminClient();
    const [profilesResult, existingSlotResult] = await Promise.all([
      admin
        .from("profiles")
        .select("id,full_name,active")
        .eq("company_id", companyId)
        .eq("role", reporterRole),
      admin
        .from("boss_remittance_reports")
        .select("id,actor_id,slot_seat,staff_name,amount")
        .eq("company_id", companyId)
        .eq("business_date", businessDate)
        .eq("reporter_role", reporterRole)
        .eq("channel", channel)
        .eq("report_slot", rawSlot),
    ]);
    if (profilesResult.error) throw profilesResult.error;
    if (existingSlotResult.error) throw existingSlotResult.error;

    // Resolve or create a non-login profile for the entered staff name.
    const normalized = staffName.trim().toLowerCase();
    const matchedProfile = (profilesResult.data ?? []).find(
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
      const prefix = reporterRole === "confirmer" ? "confirmer" : "customercare";
      const placeholderEmail = `${prefix}.${crypto.randomUUID()}@no-login.local`;
      const created = await admin.auth.admin.createUser({
        email: placeholderEmail,
        email_confirm: true,
      });
      if (created.error || !created.data.user) {
        throw created.error ?? new Error("Could not register staff name.");
      }
      const profileInsert = await admin.from("profiles").insert({
        id: created.data.user.id,
        company_id: companyId,
        full_name: resolvedName,
        email: placeholderEmail,
        role: reporterRole,
        active: true,
      });
      if (profileInsert.error) {
        await admin.auth.admin.deleteUser(created.data.user.id);
        throw profileInsert.error;
      }
      staffId = created.data.user.id;
    }

    const existingRows = (existingSlotResult.data ?? []) as {
      id: string;
      actor_id: string;
      slot_seat: number;
      staff_name: string;
      amount: string;
    }[];

    const duplicateOtherSeat = existingRows.find(
      (row) => row.slot_seat !== seat && row.actor_id === staffId,
    );
    if (duplicateOtherSeat) {
      throw new InputError(
        `${resolvedName} is already recorded on Customer Care ${duplicateOtherSeat.slot_seat} for ${rawSlot.toUpperCase()}.`,
      );
    }

    const existingSeatRow = existingRows.find((row) => row.slot_seat === seat);
    let reportId: string;
    if (existingSeatRow) {
      const updated = await admin
        .from("boss_remittance_reports")
        .update({
          actor_id: staffId,
          staff_name: resolvedName,
          amount: nextAmount,
          updated_at: new Date().toISOString(),
        })
        .eq("id", existingSeatRow.id)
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
          reporter_role: reporterRole,
          channel,
          business_date: businessDate,
          period,
          report_slot: rawSlot,
          slot_seat: seat,
          staff_name: resolvedName,
          amount: nextAmount,
          notes: "",
        })
        .select("id")
        .single();
      if (inserted.error) throw inserted.error;
      reportId = inserted.data.id;
    }

    await admin.from("audit_events").insert({
      company_id: companyId,
      actor_id: actor.id,
      affected_actor_id: staffId,
      action: "admin.boss_remittance_edited",
      subject_id: reportId,
      details: {
        actor_name: actor.full_name,
        staff_name: resolvedName,
        business_date: businessDate,
        period,
        report_slot: rawSlot,
        slot_seat: seat,
        channel,
        previous_amount: existingSeatRow?.amount ?? null,
        amount: nextAmount,
      },
    });

    revalidatePath("/dashboard/telecel");
    revalidatePath("/dashboard/customer-care");
    revalidatePath("/confirmer");
    revalidatePath("/customer-care");
  } catch (error) {
    redirectWith(returnTo, "error", errorMessage(error));
  }
  redirectWith(returnTo, "success", "Report updated.");
}
