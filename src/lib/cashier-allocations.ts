import { cents } from "@/lib/money.mjs";
import type { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;

export async function cashierAllocationTotals(
  supabase: Client,
  cashierId: string,
  filter: { throughDate?: string; onDate?: string; shiftId?: string } = {},
) {
  let query = supabase.from("allocations_app").select("id,balance_type_id,amount").eq("cashier_id", cashierId);
  if (filter.throughDate) query = query.lte("business_date", filter.throughDate);
  if (filter.onDate) query = query.eq("business_date", filter.onDate);
  if (filter.shiftId) query = query.eq("device_shift_id", filter.shiftId);
  const { data: allocations, error } = await query;
  if (error) throw error;

  const ids = (allocations ?? []).map((entry) => entry.id);
  const correctionsResult = ids.length
    ? await supabase.from("corrections_app").select("target_id,corrected_amount").eq("target_kind", "allocation").in("target_id", ids).order("created_at", { ascending: false }).order("id", { ascending: false })
    : { data: [], error: null };
  if (correctionsResult.error) throw correctionsResult.error;
  const corrected = new Map<string, string>();
  for (const entry of correctionsResult.data ?? []) {
    if (!corrected.has(entry.target_id)) corrected.set(entry.target_id, entry.corrected_amount);
  }

  const totals = new Map<string, bigint>();
  for (const entry of allocations ?? []) {
    totals.set(entry.balance_type_id, (totals.get(entry.balance_type_id) ?? BigInt(0)) + cents(corrected.get(entry.id) ?? entry.amount));
  }
  return totals;
}

export function amountFromCents(value: bigint) {
  const hundred = BigInt(100);
  const negative = value < BigInt(0);
  const absolute = negative ? -value : value;
  return `${negative ? "-" : ""}${absolute / hundred}.${(absolute % hundred).toString().padStart(2, "0")}`;
}
