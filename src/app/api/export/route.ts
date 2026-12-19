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
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const labels: Record<string, string> = {
  confirmer_id: "Confirmer", cashier_id: "Cashier", balance_type_id: "Balance type",
  created_by: "Recorded by", author_id: "Author", actor_id: "Actor",
  affected_actor_id: "Affected person", funding_id: "Funding", allocation_id: "Allocation",
  report_id: "Report", target_id: "Affected record", subject_id: "Subject",
};
const title = (field: string) => labels[field] ?? field.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
type Row = Record<string, unknown>;
const value = (row: Row, field: string) => String(row[field] ?? "");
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
  const visibleFields = fields.filter((field) => field !== "id" && field !== "company_id");
  const load = async (source: string, selected: string): Promise<Row[]> => {
    const rows: Row[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await supabase.from(source).select(selected)
        .eq("company_id", actor.company_id).order("id").range(offset, offset + 499);
      if (error) throw error;
      rows.push(...(data ?? []) as unknown as Row[]);
      if ((data ?? []).length < 500) return rows;
    }
  };
  let people: Row[], types: Row[], fundings: Row[], receipts: Row[], allocations: Row[], reports: Row[], reportLines: Row[], snapshots: Row[];
  const needsAllRecords = table === "corrections" || table === "audit_events";
  const when = (needed: boolean, source: string, selected: string) => needed ? load(source, selected) : Promise.resolve([]);
  try {
    [people, types, fundings, receipts, allocations, reports, reportLines, snapshots] = await Promise.all([
      load("profiles", "id,full_name,email"),
      load("balance_types", "id,name"),
      when(needsAllRecords || table === "receipts" || table === "reconciliation_exclusion_events", "fundings_app", "id,business_date,confirmer_id,balance_type_id,amount,reference"),
      when(needsAllRecords, "receipts_app", "id,business_date,funding_id,balance_type_id,amount,reference"),
      when(needsAllRecords || table === "acknowledgements" || table === "reconciliation_exclusion_events", "allocations_app", "id,business_date,cashier_id,balance_type_id,amount,reference"),
      when(needsAllRecords || table === "report_lines", "daily_reports", "id,business_date,cashier_id,period"),
      when(needsAllRecords, "report_lines_app", "id,report_id,balance_type_id,amount"),
      when(needsAllRecords, "balance_snapshots_app", "id,business_date,confirmer_id,balance_type_id,period,kind,amount"),
    ]);
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "We couldnâ€™t prepare the export names. Please try again.") }, { status: 500 });
  }
  const personNames = new Map(people.map((row) => [value(row, "id"), value(row, "full_name") || value(row, "email")]));
  const typeNames = new Map(types.map((row) => [value(row, "id"), value(row, "name")]));
  const recordNames = new Map<string, string>();
  const typeName = (id: string) => typeNames.get(id) ?? "Balance type";
  const personName = (id: string) => personNames.get(id) ?? "Team member";
  for (const row of fundings) recordNames.set(value(row, "id"),
    `${value(row, "business_date")} · ${personName(value(row, "confirmer_id"))} · ${typeName(value(row, "balance_type_id"))} · ${value(row, "amount")}${row.reference ? ` · ${value(row, "reference")}` : ""}`);
  for (const row of receipts) recordNames.set(value(row, "id"),
    `${value(row, "business_date")} · ${typeName(value(row, "balance_type_id"))} · ${value(row, "amount")}${row.reference ? ` · ${value(row, "reference")}` : ""}`);
  for (const row of allocations) recordNames.set(value(row, "id"),
    `${value(row, "business_date")} · ${personName(value(row, "cashier_id"))} · ${typeName(value(row, "balance_type_id"))} · ${value(row, "amount")}${row.reference ? ` · ${value(row, "reference")}` : ""}`);
  for (const row of reports) recordNames.set(value(row, "id"),
    `${value(row, "business_date")} · ${personName(value(row, "cashier_id"))} · ${value(row, "period")} report`);
  for (const row of reportLines) recordNames.set(value(row, "id"),
    `${recordNames.get(value(row, "report_id")) ?? "Report"} · ${typeName(value(row, "balance_type_id"))}`);
  for (const row of snapshots) recordNames.set(value(row, "id"),
    `${value(row, "business_date")} · ${personName(value(row, "confirmer_id"))} · ${typeName(value(row, "balance_type_id"))} · ${value(row, "period")} ${value(row, "kind")} · ${value(row, "amount")}`);
  const { data: company } = await supabase.from("companies").select("name").eq("id", actor.company_id).single();
  if (company?.name) recordNames.set(actor.company_id, company.name);
  const describe = (id: string) => personNames.get(id) ?? typeNames.get(id) ?? recordNames.get(id) ?? "Related record";
  const cleanDetails = (input: unknown): unknown => {
    if (typeof input === "string") return uuidPattern.test(input) ? describe(input) : input;
    if (Array.isArray(input)) return input.map(cleanDetails);
    if (input && typeof input === "object") return Object.fromEntries(Object.entries(input).map(([key, item]) => [key.replace(/_id$/, ""), cleanDetails(item)]));
    return input;
  };
  const display = (row: Row, field: string): unknown => {
    const id = value(row, field);
    if (!id) return "";
    if (field === "details") return cleanDetails(row[field]);
    if (field === "balance_type_id") return typeName(id);
    if (["cashier_id", "confirmer_id", "created_by", "author_id", "actor_id", "affected_actor_id"].includes(field)) return personName(id);
    if (field.endsWith("_id")) return describe(id);
    return row[field];
  };
  const lines: string[] = [visibleFields.map((field) => cell(title(field))).join(",")];
  let start = 0;
  while (true) {
    const { data, error } = await supabase
      .from(sources[table])
      .select(fields.join(","))
      .eq("company_id", actor.company_id)
      .order("id")
      .range(start, start + 499);
    if (error)
      return NextResponse.json({ error: errorMessage(error, "We couldn’t export these records. Please try again.") }, { status: 500 });
    const batch = (data ?? []) as unknown as Record<string, unknown>[];
    batch.forEach((row) => lines.push(visibleFields.map((field) => cell(display(row, field))).join(",")));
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
