import { createClient } from "@/lib/supabase/server";
type Client = Awaited<ReturnType<typeof createClient>>;
export type TransferEvent = { id: string; funding_id: string | null; allocation_id: string | null; status: "confirmed" | "disputed"; reason: string; actor_id: string; created_at: string };
export type TransferReview = { response_id: string; note: string; reviewed_by: string; created_at: string };
export async function transferEvents(supabase: Client, fundingIds: string[], allocationIds: string[]) {
  const [fundings, allocations] = await Promise.all([
    fundingIds.length ? supabase.from("transfer_responses").select("id,funding_id,allocation_id,status,reason,actor_id,created_at").in("funding_id", fundingIds) : Promise.resolve({ data: [], error: null }),
    allocationIds.length ? supabase.from("transfer_responses").select("id,funding_id,allocation_id,status,reason,actor_id,created_at").in("allocation_id", allocationIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (fundings.error) throw fundings.error;
  if (allocations.error) throw allocations.error;
  const events = [...(fundings.data ?? []), ...(allocations.data ?? [])] as TransferEvent[];
  events.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const reviewResult = events.length ? await supabase.from("transfer_problem_reviews").select("response_id,note,reviewed_by,created_at").in("response_id", events.map((event) => event.id)) : { data: [], error: null };
  if (reviewResult.error) throw reviewResult.error;
  return { events, reviews: (reviewResult.data ?? []) as TransferReview[] };
}
export function transferState(events: TransferEvent[], reviews: TransferReview[], kind: "funding" | "allocation", id: string) {
  const event = events.find((item) => (kind === "funding" ? item.funding_id : item.allocation_id) === id);
  const review = event && reviews.find((item) => item.response_id === event.id);
  return { event, review, status: event?.status === "confirmed" ? "Confirmed" : event?.status === "disputed" && !review ? "Problem reported" : "Awaiting your confirmation" };
}
