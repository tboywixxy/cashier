import { NextRequest, NextResponse } from "next/server";
import { getActor } from "@/lib/auth";
import { errorMessage } from "@/lib/validation";

const columns = {
  fundings: [
    "id",
    "company_id",
    "business_date",
    "confirmer_id",
    "balance_type_id",
    "amount",
    "reference",
    "notes",
    "created_by",
    "created_at",
  ],
  receipts: [
    "id",
    "company_id",
    "funding_id",
    "business_date",
    "balance_type_id",
    "amount",
    "reference",
    "notes",
    "created_by",
    "created_at",
  ],
  allocations: [
    "id",
    "company_id",
    "business_date",
    "cashier_id",
    "balance_type_id",
    "amount",
    "reference",
    "notes",
    "created_by",
    "created_at",
  ],
  acknowledgements: [
    "id",
    "company_id",
    "allocation_id",
    "cashier_id",
    "status",
    "note",
    "created_at",
  ],
  daily_reports: [
    "id",
    "company_id",
    "cashier_id",
    "business_date",
    "period",
    "notes",
    "submitted_at",
  ],
  report_lines: ["id", "company_id", "report_id", "balance_type_id", "amount"],
  balance_snapshots: ["id", "company_id", "confirmer_id", "business_date", "period", "kind", "balance_type_id", "amount", "notes", "created_by", "created_at"],
  corrections: [
    "id",
    "company_id",
    "target_kind",
    "target_id",
    "original_amount",
    "corrected_amount",
    "reason",
    "author_id",
    "author_name",
    "author_role",
    "created_at",
  ],
  audit_events: [
    "id",
    "company_id",
    "actor_id",
    "affected_actor_id",
    "action",
    "subject_id",
    "details",
    "created_at",
  ],
  reconciliation_exclusion_events: ["id", "company_id", "target_kind", "target_id", "excluded", "reason", "actor_id", "created_at"],
} as const;
type Table = keyof typeof columns;
const sources: Record<Table, string> = {
  fundings: "fundings_app",
  receipts: "receipts_app",
  allocations: "allocations_app",
  acknowledgements: "acknowledgements",
  daily_reports: "daily_reports",
  report_lines: "report_lines_app",
  balance_snapshots: "balance_snapshots_app",
  corrections: "corrections_app",
  audit_events: "audit_events",
  reconciliation_exclusion_events: "reconciliation_exclusion_events",
};
function cell(value: unknown) {
  let text = value && typeof value === "object" ? JSON.stringify(value) : String(value ?? "");
  if (/^[=+@-]/.test(text)) text = `'${text}`; // Spreadsheet formula injection guard.
  return `"${text.replaceAll('"', '""')}"`;
}
export async function GET(request: NextRequest) {
  const { supabase, actor } = await getActor();
  if (!actor)
    return NextResponse.json({ error: "Your session has ended. Sign in and try again." }, { status: 401 });
  if (actor.role !== "company_admin" || !actor.company_id)
    return NextResponse.json({ error: "You don’t have access to export these records." }, { status: 403 });
  const table = request.nextUrl.searchParams.get("table") as Table;
  if (!Object.hasOwn(columns, table))
    return NextResponse.json({ error: "Choose a valid export." }, { status: 400 });
  const fields = columns[table];
  const lines: string[] = [fields.map(cell).join(",")];
  let start = 0;
  while (true) {
    const { data, error } = await supabase
      .from(sources[table])
      .select(fields.join(","))
      .eq("company_id", actor.company_id)
      .range(start, start + 499);
    if (error)
      return NextResponse.json({ error: errorMessage(error, "We couldn’t export these records. Please try again.") }, { status: 500 });
    const batch = (data ?? []) as unknown as Record<string, unknown>[];
    batch.forEach((row) =>
      lines.push(fields.map((field) => cell(row[field])).join(",")),
    );
    if (batch.length < 500) break;
    start += 500;
  }
  return new NextResponse(`\uFEFF${lines.join("\r\n")}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${table}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
