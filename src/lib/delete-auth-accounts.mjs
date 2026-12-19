// The database has already validated scope, saved the immutable target list,
// and revoked access. Never accept browser-supplied user IDs in this function.
export async function deleteAuthAccounts(admin, request) {
  if (request.completed) return true;
  // Bound each server action so large teams can be continued safely.
  for (const id of request.user_ids.slice(0, 10)) {
    const { error } = await admin.auth.admin.deleteUser(id, true);
    // A retry can encounter an identity already removed by Supabase. No other
    // failure (including storage ownership) counts as successful deletion.
    if (error && error.code !== "user_not_found") throw error;
    const result = await admin.rpc("complete_account_deletion", { p_request: request.id, p_user: id });
    if (result.error) throw result.error;
  }
  const result = await admin.rpc("complete_account_deletion", { p_request: request.id, p_user: null });
  if (result.error) throw result.error;
  return result.data === true;
}
