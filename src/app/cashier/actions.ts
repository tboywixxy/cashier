"use server";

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

    const existingShiftResult = await admin
      .from("device_shifts")
      .select("id,cashier_id,status")
      .eq("company_id", companyId)
      .eq("device_id", deviceId)
      .eq("business_date", today)
      .eq("period", period)
      .maybeSingle();
    if (existingShiftResult.error) throw existingShiftResult.error;

    let shiftId: string;
    const existing = existingShiftResult.data;
    if (existing) {
      if (existing.cashier_id && existing.cashier_id !== cashierId) {
        throw new InputError("This device and shift has already been submitted by another cashier.");
      }
      const updateResult = await admin
        .from("device_shifts")
        .update({
          cashier_id: cashierId,
          status: "finished",
          started_at: new Date().toISOString(),
          ended_at: new Date().toISOString(),
        })
        .eq("id", existing.id);
      if (updateResult.error) throw updateResult.error;
      shiftId = existing.id;
    } else {
      const priorResult = await admin
        .from("device_shifts")
        .select("id,business_date,period")
        .eq("company_id", companyId)
        .eq("device_id", deviceId)
        .lte("business_date", today)
        .order("business_date", { ascending: false })
        .limit(5);
      if (priorResult.error) throw priorResult.error;
      const prior = (priorResult.data ?? []).find(
        (item) => item.business_date < today || (item.business_date === today && period === "night" && item.period === "morning"),
      );
      const nowIso = new Date().toISOString();
      const insertShift = await admin
        .from("device_shifts")
        .insert({
          company_id: companyId,
          device_id: deviceId,
          cashier_id: cashierId,
          business_date: today,
          period,
          status: "finished",
          assigned_by: cashierId,
          previous_shift_id: prior?.id ?? null,
          started_at: nowIso,
          ended_at: nowIso,
        })
        .select("id")
        .single();
      if (insertShift.error) throw insertShift.error;
      shiftId = insertShift.data.id;
    }

    for (const line of lines) {
      const balanceUpsert = await admin
        .from("device_shift_balances")
        .upsert(
          {
            company_id: companyId,
            shift_id: shiftId,
            balance_type_id: line.balance_type_id,
            opening_amount: line.opening,
            opening_reason: "",
            actual_closing: line.remaining,
          },
          { onConflict: "shift_id,balance_type_id" },
        );
      if (balanceUpsert.error) throw balanceUpsert.error;

      const reportInsert = await admin
        .from("staff_daily_money_reports")
        .insert({
          company_id: companyId,
          actor_id: cashierId,
          shift_id: shiftId,
          period,
          business_date: today,
          balance_type_id: line.balance_type_id,
          opening: line.opening,
          received: line.received,
          spent: line.spent,
          remaining: line.remaining,
        })
        .select("id")
        .single();
      if (reportInsert.error) throw reportInsert.error;

      await admin.from("audit_events").insert({
        company_id: companyId,
        actor_id: cashierId,
        affected_actor_id: cashierId,
        action: "staff.money_reported",
        subject_id: reportInsert.data.id,
        details: {
          actor_name: resolvedName,
          business_date: today,
          shift_id: shiftId,
          period,
          balance_type_id: line.balance_type_id,
          opening: line.opening,
          received: line.received,
          spent: line.spent,
          remaining: line.remaining,
        },
      });
    }

    revalidatePath("/dashboard");
    summaryQuery = `submitted=1&cashier=${encodeURIComponent(resolvedName)}&device=${encodeURIComponent(device.name)}&shift=${encodeURIComponent(period)}`;
  } catch (error) {
    redirect(`/cashier?error=${encodeURIComponent(errorMessage(error))}`);
  }
  redirect(`/cashier?${summaryQuery}`);
}
