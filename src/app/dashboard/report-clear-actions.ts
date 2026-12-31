"use server";

import { revalidatePath } from "next/cache";
import { requireActor } from "@/lib/auth";
import { date, errorMessage, InputError, uuid } from "@/lib/validation";
import type { ReportClearPreview, ReportClearTarget } from "@/lib/report-clear";

function parameters(target: ReportClearTarget) {
  if (!["cashier", "confirmer", "telecel", "customer-care"].includes(target.stage)
    || !["morning", "night"].includes(target.period)) throw new InputError("Choose a valid report and shift.");
  if (target.stage !== "cashier" && !target.personId) throw new InputError("Choose a staff member.");
  if ((target.stage === "telecel" || target.stage === "customer-care") && target.seat !== 1 && target.seat !== 2) throw new InputError("Choose a valid staff tab.");
  if (target.stage === "telecel" && target.seat !== 1) throw new InputError("Choose a valid Telecel report.");
  return {
    p_date: date(target.day),
    p_period: target.period,
    p_stage: target.stage,
    p_person: target.personId ? uuid(target.personId, "staff member") : null,
    p_shift: target.stage === "cashier" ? uuid(target.shiftId ?? null, "shift") : null,
    p_seat: target.stage === "telecel" || target.stage === "customer-care" ? target.seat : null,
  };
}

export async function previewReportClear(target: ReportClearTarget): Promise<{ preview?: ReportClearPreview; error?: string }> {
  const { supabase } = await requireActor(["company_admin"]);
  try {
    const result = await supabase.rpc("preview_report_clear", parameters(target));
    if (result.error) throw result.error;
    return { preview: result.data as ReportClearPreview };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

export async function clearReportRecords(target: ReportClearTarget, version: string): Promise<{ resubmitUrl?: string; error?: string }> {
  const { supabase } = await requireActor(["company_admin"]);
  try {
    if (typeof version !== "string" || !/^[a-f0-9]{32}$/.test(version)) throw new InputError("Review the confirmation again.");
    const result = await supabase.rpc("admin_clear_report_records", { ...parameters(target), p_version: version });
    if (result.error) throw result.error;
    const clearId = uuid(result.data, "cleared report");
    try {
      revalidatePath("/dashboard", "layout");
      for (const path of ["/cashier", "/confirmer", "/customer-care", "/api/cashier/reports"]) revalidatePath(path);
    } catch (error) {
      console.error("Records cleared, but the page cache could not refresh", error);
    }
    const path = target.stage === "cashier" ? "/cashier" : target.stage === "customer-care" ? "/customer-care" : "/confirmer";
    return { resubmitUrl: `${path}?${target.stage === "telecel" ? "tab=telecel&" : ""}reset=${clearId}` };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}
