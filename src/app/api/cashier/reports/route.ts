import { NextRequest, NextResponse } from "next/server";
import { getActor } from "@/lib/auth";
import { amountFromCents, cashierAllocationTotals } from "@/lib/cashier-allocations";

export async function GET(request: NextRequest) {
  const { supabase, actor } = await getActor();
  if (!actor) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (actor.role !== "cashier") return NextResponse.json({ error: "This page is for cashiers." }, { status: 403 });

  const date = request.nextUrl.searchParams.get("date") ?? "";
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    return NextResponse.json({ error: "Choose a valid business date." }, { status: 400 });
  }

  const [{ data: reports, error: reportError }, { data: types, error: typesError }] = await Promise.all([
    supabase.from("daily_reports").select("id,period,notes,submitted_at").eq("cashier_id", actor.id).eq("business_date", date).order("submitted_at", { ascending: false }),
    supabase.from("balance_types").select("id").eq("company_id", actor.company_id).eq("active", true),
  ]);
  if (reportError) return NextResponse.json({ error: "Could not load reports for this date." }, { status: 500 });
  if (typesError) return NextResponse.json({ error: "Could not load balance types." }, { status: 500 });
  let totals: Awaited<ReturnType<typeof cashierAllocationTotals>>;
  try {
    totals = await cashierAllocationTotals(supabase, actor.id, { throughDate: date });
  } catch {
    return NextResponse.json({ error: "Could not load allocated balances." }, { status: 500 });
  }
  const limits = (types ?? []).map((type) => ({ balance_type_id: type.id, allocated: amountFromCents(totals.get(type.id) ?? BigInt(0)) }));

  const ids = (reports ?? []).map((report) => report.id);
  if (!ids.length) return NextResponse.json({ reports: [], limits }, { headers: { "Cache-Control": "private, no-store" } });

  const { data: lines, error: lineError } = await supabase
    .from("report_lines_app")
    .select("id,report_id,balance_type_id,amount")
    .in("report_id", ids);
  if (lineError) return NextResponse.json({ error: "Could not load report amounts." }, { status: 500 });

  const lineIds = (lines ?? []).map((line) => line.id);
  const { data: corrections, error: correctionError } = lineIds.length
    ? await supabase
        .from("corrections_app")
        .select("target_id,corrected_amount")
        .eq("target_kind", "report_line")
        .in("target_id", lineIds)
        .order("created_at", { ascending: false })
    : { data: [], error: null };
  if (correctionError) return NextResponse.json({ error: "Could not load corrected amounts." }, { status: 500 });

  const latest = new Map<string, string>();
  for (const correction of corrections ?? []) {
    if (!latest.has(correction.target_id)) latest.set(correction.target_id, correction.corrected_amount);
  }
  return NextResponse.json({
    limits,
    reports: (reports ?? []).map((report) => ({
      ...report,
      lines: (lines ?? []).filter((line) => line.report_id === report.id).map((line) => ({
        balance_type_id: line.balance_type_id,
        amount: latest.get(line.id) ?? line.amount,
        corrected: latest.has(line.id),
      })),
    })),
  }, { headers: { "Cache-Control": "private, no-store" } });
}
