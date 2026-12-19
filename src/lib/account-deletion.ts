import type { createClient } from "@/lib/supabase/server";

export type DeletionState = {
  staff: { id: string; completed: boolean }[];
  companies: { id: string; completed: boolean }[];
};
export type DeletionPreview = {
  kind: "staff" | "company";
  target_id: string;
  label: string;
  confirmation: string;
  company_id: string;
  request_id: string | null;
  completed: boolean;
  target_ids: string[];
  members: { id: string; full_name: string; email: string; role: string; completed: boolean }[];
};

export async function getDeletionState(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data, error } = await supabase.rpc("account_deletion_state");
  // Deployment order is safe: existing features work before the migration.
  if (error?.code === "PGRST202" || error?.code === "42883") return null;
  if (error) throw error;
  return data as DeletionState;
}
