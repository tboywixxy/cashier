import type { Actor } from "@/lib/auth";
import { displayDate } from "@/lib/format";
import { cents } from "@/lib/money.mjs";
import { formatSignedCents } from "@/lib/reconciliation.mjs";
import type { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;
type Entry = { id: string; balance_type_id: string; amount: string };

async function effectiveTotals(supabase: Client, entries: Entry[], kind: "funding" | "receipt" | "allocation" | "report_line") {
  const ids = entries.map((entry) => entry.id);
  const result = ids.length
    ? await supabase.from("corrections_app").select("target_id,corrected_amount").eq("target_kind", kind).in("target_id", ids).order("created_at", { ascending: false }).order("id", { ascending: false })
    : { data: [], error: null };
  if (result.error) throw result.error;
  const corrections = new Map<string, string>();
  for (const item of result.data ?? []) {
    if (!corrections.has(item.target_id)) corrections.set(item.target_id, item.corrected_amount);
  }
  const totals = new Map<string, bigint>();
  for (const entry of entries) {
    totals.set(entry.balance_type_id, (totals.get(entry.balance_type_id) ?? BigInt(0)) + cents(corrections.get(entry.id) ?? entry.amount));
  }
  return totals;
}

function addTotals(target: Map<string, bigint>, source: Map<string, bigint>) {
  for (const [typeId, amount] of source) target.set(typeId, (target.get(typeId) ?? BigInt(0)) + amount);
  return target;
}

async function sentTotalsForDay(supabase: Client, actor: Actor, kind: "funding" | "allocation", date: string) {
  const table = kind === "funding" ? "fundings_app" : "allocations_app";
  let query = supabase.from(table).select("id,balance_type_id,amount").eq("company_id", actor.company_id!).eq("business_date", date);
  if (actor.role === "confirmer") query = query.eq(kind === "funding" ? "confirmer_id" : "created_by", actor.id);
  if (actor.role === "cashier") query = query.eq("cashier_id", actor.id);
  const result = await query;
  if (result.error) throw result.error;
  return effectiveTotals(supabase, result.data ?? [], kind);
}

async function receivedTotalsForDay(supabase: Client, actor: Actor, date: string) {
  let fundingsQuery = supabase.from("fundings_app").select("id,balance_type_id,amount").eq("company_id", actor.company_id!).eq("business_date", date);
  if (actor.role === "confirmer") fundingsQuery = fundingsQuery.eq("confirmer_id", actor.id);
  const fundingsResult = await fundingsQuery;
  if (fundingsResult.error) throw fundingsResult.error;
  const fundings = fundingsResult.data ?? [];
  const fundingIds = fundings.map((entry) => entry.id);
  if (!fundingIds.length) return new Map<string, bigint>();
  const [receiptsResult, responsesResult] = await Promise.all([
    supabase.from("receipts_app").select("id,funding_id,balance_type_id,amount").eq("company_id", actor.company_id!).in("funding_id", fundingIds),
    supabase.from("transfer_responses").select("funding_id").eq("company_id", actor.company_id!).eq("status", "confirmed").in("funding_id", fundingIds),
  ]);
  if (receiptsResult.error) throw receiptsResult.error;
  if (responsesResult.error) throw responsesResult.error;
  const legacyFundingIds = new Set((receiptsResult.data ?? []).map((entry) => entry.funding_id));
  const confirmedIds = new Set((responsesResult.data ?? []).map((response) => response.funding_id));
  const [legacyTotals, confirmedTotals] = await Promise.all([
    effectiveTotals(supabase, receiptsResult.data ?? [], "receipt"),
    effectiveTotals(supabase, fundings.filter((entry) => !legacyFundingIds.has(entry.id) && confirmedIds.has(entry.id)), "funding"),
  ]);
  return addTotals(legacyTotals, confirmedTotals);
}

export async function DashboardBalanceSummary({ supabase, actor, date }: { supabase: Client; actor: Actor; date: string }) {
  if (actor.role === "platform_admin" || !actor.company_id) return null;
  const today = date;
  let types: { id: string; name: string; active: boolean }[] = [];
  let primary = new Map<string, bigint>();
  let secondary = new Map<string, bigint>();
  let tertiary = new Map<string, bigint>();
  let primaryLabel = "";
  let secondaryLabel = "";
  let tertiaryLabel = "";
  let failed = false;
  try {
    const typesResult = await supabase.from("balance_types").select("id,name,active").eq("company_id", actor.company_id).order("name");
    if (typesResult.error) throw typesResult.error;
    types = typesResult.data ?? [];

    if (actor.role === "cashier") {
      primaryLabel = "Last balance";
      secondaryLabel = "Allocated to you";
      const [reportResult, todayTotals] = await Promise.all([
        supabase.from("daily_reports").select("id").eq("cashier_id", actor.id).lte("business_date", today).order("business_date", { ascending: false }).order("submitted_at", { ascending: false }).limit(1).maybeSingle(),
        sentTotalsForDay(supabase, actor, "allocation", today),
      ]);
      if (reportResult.error) throw reportResult.error;
      secondary = todayTotals;
      if (reportResult.data) {
        const lineResult = await supabase.from("report_lines_app").select("id,balance_type_id,amount").eq("report_id", reportResult.data.id);
        if (lineResult.error) throw lineResult.error;
        primary = await effectiveTotals(supabase, lineResult.data ?? [], "report_line");
      }
    } else if (actor.role === "confirmer") {
      primaryLabel = "Boss sent";
      secondaryLabel = "Confirmed received";
      tertiaryLabel = "To cashiers";
      [primary, secondary, tertiary] = await Promise.all([
        sentTotalsForDay(supabase, actor, "funding", today),
        receivedTotalsForDay(supabase, actor, today),
        sentTotalsForDay(supabase, actor, "allocation", today),
      ]);
    } else {
      primaryLabel = "Boss sent";
      secondaryLabel = "Confirmed received";
      tertiaryLabel = "To cashiers";
      [primary, secondary, tertiary] = await Promise.all([
        sentTotalsForDay(supabase, actor, "funding", today),
        receivedTotalsForDay(supabase, actor, today),
        sentTotalsForDay(supabase, actor, "allocation", today),
      ]);
    }

  } catch (error) {
    console.error("Dashboard balances could not load", error);
    failed = true;
  }
  if (failed) return <p className="dashboard-balance-unavailable">Balances are temporarily unavailable.</p>;
  types = types.filter((type) => type.active || primary.has(type.id) || secondary.has(type.id) || tertiary.has(type.id));
  if (!types.length) return null;
  return <div className="dashboard-balance-summary" aria-label={`Balances by type for ${displayDate(today)}`}>
    {types.map((type) => <div className={`dashboard-balance-item${tertiaryLabel ? " dashboard-balance-item-three" : ""}`} key={type.id}>
      <strong title={`${type.name} · ${displayDate(today)}`}>{type.name} <small>· {displayDate(today)}</small></strong>
      <span><small>{primaryLabel}</small><b>{primary.has(type.id) ? formatSignedCents(primary.get(type.id)!) : actor.role === "cashier" ? "—" : "0.00"}</b></span>
      {secondaryLabel && <span><small>{secondaryLabel}</small><b>{formatSignedCents(secondary.get(type.id) ?? BigInt(0))}</b></span>}
      {tertiaryLabel && <span><small>{tertiaryLabel}</small><b>{formatSignedCents(tertiary.get(type.id) ?? BigInt(0))}</b></span>}
    </div>)}
  </div>;
}
