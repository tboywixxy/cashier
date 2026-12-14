import { NextRequest, NextResponse } from "next/server";
import { getActor } from "@/lib/auth";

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
  corrections: [
    "id",
    "company_id",
    "target_kind",
    "target_id",
    "original_amount",
    "corrected_amount",
    "reason",
    "author_id",
    "created_at",
  ],
} as const;
type Table = keyof typeof columns;
const sources: Record<Table, string> = {
  fundings: "fundings_app",
  receipts: "receipts_app",
  allocations: "allocations_app",
  acknowledgements: "acknowledgements",
  daily_reports: "daily_reports",
  report_lines: "report_lines_app",
  corrections: "corrections_app",
};
function cell(value: unknown) {
  let text = String(value ?? "");
  if (/^[=+@-]/.test(text)) text = `'${text}`; // Spreadsheet formula injection guard.
  return `"${text.replaceAll('"', '""')}"`;
}
export async function GET(request: NextRequest) {
  const { supabase, actor } = await getActor();
  if (!actor)
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (actor.role !== "company_admin" || !actor.company_id)
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const table = request.nextUrl.searchParams.get("table") as Table;
  if (!Object.hasOwn(columns, table))
    return NextResponse.json({ error: "Invalid export" }, { status: 400 });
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
      return NextResponse.json({ error: error.message }, { status: 500 });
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
