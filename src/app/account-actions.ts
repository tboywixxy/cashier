"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireActor } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { deleteAuthAccounts } from "@/lib/delete-auth-accounts.mjs";
import { InputError, errorMessage, required, uuid } from "@/lib/validation";
import { getDeletionState, type DeletionPreview } from "@/lib/account-deletion";

export type DeleteAccountState = { error: string | null; pending: boolean };

export async function previewAccountDeletion(kind: "staff" | "company", targetId: string): Promise<{ preview: DeletionPreview | null; error: string | null }> {
  try {
    const { supabase, actor } = await requireActor(["company_admin", "platform_admin"]);
    if (kind !== (actor.role === "platform_admin" ? "company" : "staff")) throw new InputError("You do not have permission to delete this account.");
    if (!await getDeletionState(supabase)) throw new Error("Deletion is unavailable.");
    const { data, error } = await supabase.rpc("preview_account_deletion", { p_kind: kind, p_target: uuid(targetId, "account") });
    if (error) throw error;
    return { preview: data as DeletionPreview, error: null };
  } catch (error) {
    return { preview: null, error: errorMessage(error, "Account deletion is unavailable. Ask the project owner to check the database update.") };
  }
}

export async function deleteAccount(_previous: DeleteAccountState, form: FormData): Promise<DeleteAccountState> {
  const { supabase, actor } = await requireActor(["company_admin", "platform_admin"]);
  const company = actor.role === "platform_admin";
  let requested = false;
  try {
    const kind = required(form.get("kind"), "Deletion type", 10);
    if (kind !== (company ? "company" : "staff")) throw new InputError("You do not have permission to delete this account.");
    const target = uuid(form.get("target_id"), "account");
    const expected = form.getAll("expected_id").map(value => uuid(value, "account"));
    const confirmation = required(form.get("confirmation"), "Confirmation", 254);
    // Scope and current membership are checked transactionally in the database,
    // using the caller's verified JWT rather than the service role.
    const { data, error } = await supabase.rpc("request_account_deletion", {
      p_kind: kind, p_target: target, p_confirmation: confirmation, p_expected_ids: expected,
    });
    if (error) throw error;
    requested = true;
    const completed = await deleteAuthAccounts(createAdminClient(), data);
    revalidatePath("/dashboard", "layout");
    if (!completed) return { error: "Access is blocked. Some accounts still need deletion. Continue to finish the remaining accounts.", pending: true };
  } catch (error) {
    // Never log Auth user objects, tokens, passwords, or arbitrary provider errors.
    console.error("Account deletion could not finish", { requested, code: (error as { code?: string })?.code });
    if (requested) {
      revalidatePath("/dashboard", "layout");
      return { error: "Access is blocked, but account deletion is still pending. Retry to finish. If it keeps failing, contact the project owner.", pending: true };
    }
    return { error: errorMessage(error, "We couldn’t confirm the deletion status. Refresh the page and try again."), pending: false };
  }
  redirect(company ? "/dashboard?tab=companies&success=Company%20and%20team%20deleted" : "/dashboard/team?tab=members&success=Account%20deleted");
}
