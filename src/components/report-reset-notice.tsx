import type { ReportResetContext } from "@/lib/report-clear";

export function ReportResetNotice({ reset }: { reset?: ReportResetContext }) {
  if (!reset) return null;
  return <div className="banner warn" role="status">
    Resubmitting the cleared {reset.period === "morning" ? "Morning" : "Night"} shift for <strong>{reset.day}</strong>
    {reset.slots.length > 0 ? ` (${reset.slots.join(" and ")})` : ""}. Use today’s passcode.
  </div>;
}
