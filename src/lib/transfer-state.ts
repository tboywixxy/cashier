import { createClient } from "@/lib/supabase/server";
type Client = Awaited<ReturnType<typeof createClient>>;
export type TransferEvent = { id: string; funding_id: string | null; allocation_id: string | null; status: "confirmed" | "disputed" | "recorded"; reason: string; actor_id: string; created_at: string };
export type TransferReview = { response_id: string; note: string; reviewed_by: string; created_at: string };
export async function transferEvents(supabase: Client, fundingIds: string[], allocationIds: string[]) {
  const events: TransferEvent[] = [];
  for (const [column, ids] of [["funding_id", fundingIds], ["allocation_id", allocationIds]] as const) {
    for (let offset = 0; offset < ids.length; offset += 50) {
      for (let start = 0; ; start += 500) {
        const result = await supabase.from("transfer_responses").select("id,funding_id,allocation_id,status,reason,actor_id,created_at").in(column, ids.slice(offset, offset + 50)).order("created_at", { ascending: false }).order("id", { ascending: false }).range(start, start + 499);
        if (result.error) throw result.error;
        events.push(...((result.data ?? []) as TransferEvent[]));
        if ((result.data ?? []).length < 500) break;
      }
    }
  }
  events.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const reviews: TransferReview[] = [];
  for (let offset = 0; offset < events.length; offset += 50) {
    const result = await supabase.from("transfer_problem_reviews").select("response_id,note,reviewed_by,created_at").in("response_id", events.slice(offset, offset + 50).map((event) => event.id));
    if (result.error) throw result.error;
    reviews.push(...((result.data ?? []) as TransferReview[]));
  }
  return { events, reviews };
}
export function transferState(events: TransferEvent[], reviews: TransferReview[], kind: "funding" | "allocation", id: string) {
  const event = events.find((item) => (kind === "funding" ? item.funding_id : item.allocation_id) === id);
  const review = event && reviews.find((item) => item.response_id === event.id);
  return { event, review, status: event?.status === "confirmed" ? "Confirmed" : event?.status === "recorded" ? "Recorded" : event?.status === "disputed" && !review ? "Problem reported" : "Awaiting your confirmation" };
}
export function isCreditedTransfer(status: string) { return status === "Confirmed" || status === "Recorded"; }
