"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { businessToday } from "@/lib/format";
import { isRemittanceSlot, resolveConfirmerTelecelSeat, slotPeriod } from "@/lib/boss-remittances";
import { amount, errorMessage, InputError, optional, required, uuid } from "@/lib/validation";

export async function submitConfirmerQuickReport(form: FormData) {
  let summaryQuery = "";
  try {
    const admin = createAdminClient();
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
      admin.from("balance_types").select("id,name").eq("company_id", companyId).eq("active", true).order("name"),
      admin.from("profiles").select("id,full_name,active").eq("company_id", companyId).eq("role", "confirmer"),
    ]);
    if (companyResult.error) throw companyResult.error;
    if (devicesResult.error) throw devicesResult.error;
    if (typesResult.error) throw typesResult.error;
    if (confirmersResult.error) throw confirmersResult.error;

    const company = companyResult.data;
    const devices = devicesResult.data ?? [];
    const types = typesResult.data ?? [];

    if (!company) throw new InputError("Company not found.");
    if (!types.length) throw new InputError("No active money types are configured.");

    const today = businessToday(company.timezone);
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

    for (const line of reportLines) {
      const reportInsert = await admin
        .from("staff_daily_money_reports")
        .insert({
          company_id: companyId,
          actor_id: confirmerId,
          shift_id: null,
          period,
          business_date: today,
          balance_type_id: line.balance_type_id,
          opening: line.opening,
          received: line.received,
          spent: null,
          remaining: line.remaining,
        })
        .select("id")
        .single();
      if (reportInsert.error) throw reportInsert.error;

      await admin.from("audit_events").insert({
        company_id: companyId,
        actor_id: confirmerId,
        affected_actor_id: confirmerId,
        action: "staff.money_reported",
        subject_id: reportInsert.data.id,
        details: {
          actor_name: resolvedName,
          business_date: today,
          period,
          balance_type_id: line.balance_type_id,
          opening: line.opening,
          received: line.received,
          remaining: line.remaining,
        },
      });
    }

    const shiftCache = new Map<string, { id: string; cashier_id: string | null }>();
    for (const transfer of deviceTransfers) {
      let shiftRow = shiftCache.get(transfer.device_id);
      if (!shiftRow) {
        const existingShift = await admin
          .from("device_shifts")
          .select("id,cashier_id,status")
          .eq("company_id", companyId)
          .eq("device_id", transfer.device_id)
          .eq("business_date", today)
          .eq("period", period)
          .maybeSingle();
        if (existingShift.error) throw existingShift.error;
        if (existingShift.data) {
          shiftRow = { id: existingShift.data.id, cashier_id: existingShift.data.cashier_id };
        } else {
          const priorResult = await admin
            .from("device_shifts")
            .select("id,business_date,period")
            .eq("company_id", companyId)
            .eq("device_id", transfer.device_id)
            .lte("business_date", today)
            .order("business_date", { ascending: false })
            .limit(5);
          if (priorResult.error) throw priorResult.error;
          const prior = (priorResult.data ?? []).find(
            (item) => item.business_date < today || (item.business_date === today && period === "night" && item.period === "morning"),
          );
          const insertedShift = await admin
            .from("device_shifts")
            .insert({
              company_id: companyId,
              device_id: transfer.device_id,
              cashier_id: null,
              business_date: today,
              period,
              status: "assigned",
              assigned_by: confirmerId,
              previous_shift_id: prior?.id ?? null,
            })
            .select("id,cashier_id")
            .single();
          if (insertedShift.error) throw insertedShift.error;
          shiftRow = { id: insertedShift.data.id, cashier_id: insertedShift.data.cashier_id };
        }
        shiftCache.set(transfer.device_id, shiftRow);
      }

      const allocationInsert = await admin
        .from("allocations")
        .insert({
          company_id: companyId,
          cashier_id: shiftRow.cashier_id,
          business_date: today,
          device_shift_id: shiftRow.id,
          balance_type_id: transfer.balance_type_id,
          amount: transfer.amount,
          created_by: confirmerId,
        })
        .select("id")
        .single();
      if (allocationInsert.error) throw allocationInsert.error;

      const responseInsert = await admin
        .from("transfer_responses")
        .insert({
          company_id: companyId,
          allocation_id: allocationInsert.data.id,
          status: "recorded",
          actor_id: confirmerId,
        });
      if (responseInsert.error) throw responseInsert.error;
    }

    revalidatePath("/dashboard");
    summaryQuery = `submitted=1&confirmer=${encodeURIComponent(resolvedName)}&shift=${encodeURIComponent(period)}`;
  } catch (error) {
    redirect(`/confirmer?error=${encodeURIComponent(errorMessage(error))}`);
  }
  redirect(`/confirmer?${summaryQuery}`);
}

export async function submitConfirmerTelecelReport(form: FormData) {
  let summaryQuery = "";
  try {
    const admin = createAdminClient();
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

    const period = slotPeriod(rawSlot);
    const existingResult = await admin
      .from("boss_remittance_reports")
      .select("id,actor_id,staff_name,slot_seat")
      .eq("company_id", companyId)
      .eq("business_date", today)
      .eq("reporter_role", "confirmer")
      .eq("channel", "telecel")
      .eq("report_slot", rawSlot);
    if (existingResult.error) throw existingResult.error;

    const resolution = resolveConfirmerTelecelSeat(
      (existingResult.data ?? []) as { id: string; actor_id: string; staff_name: string; slot_seat: number }[],
      confirmerId,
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
          actor_id: confirmerId,
          reporter_role: "confirmer",
          channel: "telecel",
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
      actor_id: confirmerId,
      affected_actor_id: confirmerId,
      action: "confirmer.telecel_reported",
      subject_id: reportId,
      details: {
        actor_name: resolvedName,
        business_date: today,
        period,
        report_slot: rawSlot,
        channel: "telecel",
        amount: sentAmount,
        notes,
      },
    });

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/telecel");
    revalidatePath("/confirmer");
    summaryQuery = `tab=telecel&telecel_submitted=1&confirmer=${encodeURIComponent(resolvedName)}&slot=${encodeURIComponent(rawSlot)}`;
  } catch (error) {
    redirect(`/confirmer?tab=telecel&error=${encodeURIComponent(errorMessage(error))}`);
  }
  redirect(`/confirmer?${summaryQuery}`);
}
