import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ReportClearStage, ReportResetContext } from "@/lib/report-clear";

export async function readReportReset(id: string | undefined, stage: ReportClearStage): Promise<ReportResetContext | undefined> {
  if (!id) return undefined;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const admin = createAdminClient();
  const result = await admin.from("admin_report_clears")
    .select("id,company_id,business_date,period,snapshot").eq("id", id).eq("stage", stage).maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) notFound();
  const snapshot = result.data.snapshot as { device_shifts?: { device_id: string }[]; boss_remittance_reports?: { report_slot: string }[] };
  return {
    id: result.data.id, companyId: result.data.company_id, day: result.data.business_date, period: result.data.period,
    deviceId: snapshot.device_shifts?.[0]?.device_id,
    slots: [...new Set(snapshot.boss_remittance_reports?.map(row => row.report_slot) ?? [])],
  };
}
