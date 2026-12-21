import type { createClient } from "@/lib/supabase/server";
type Client = Awaited<ReturnType<typeof createClient>>;

/** Read every correction for these entries, then retain the latest for each. */
export async function latestTransferCorrections(supabase: Client, ids: string[]) {
  const latest = new Map<string, string>();
  for (let offset = 0; offset < ids.length; offset += 50) {
    const chunk = ids.slice(offset, offset + 50);
    for (let start = 0; ; start += 500) {
      const result = await supabase.from("corrections_app").select("target_id,corrected_amount").in("target_id", chunk).order("created_at", { ascending: false }).order("id", { ascending: false }).range(start, start + 499);
      if (result.error) throw result.error;
      for (const correction of result.data ?? []) if (!latest.has(correction.target_id)) latest.set(correction.target_id, correction.corrected_amount);
      if ((result.data ?? []).length < 500) break;
    }
  }
  return latest;
}
