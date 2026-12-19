import type { SupabaseClient } from "@supabase/supabase-js";
export function deleteAuthAccounts(admin: SupabaseClient, request: {
  id: string; completed: boolean; user_ids: string[];
}): Promise<boolean>;
