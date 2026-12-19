const emailTypes = new Set(["invite", "recovery", "email", "signup", "magiclink", "email_change"]);

// The SDK verifies the token and user. URL parameters can choose only between
// these two internal destinations, never an arbitrary next/redirect_to URL.
export async function completeAuthCallback(auth, callbackUrl) {
  const url = new URL(callbackUrl);
  const query = url.searchParams;
  const fragment = new URLSearchParams(url.hash.slice(1));
  let type = query.get("type") || fragment.get("type");
  const tokenHash = query.get("token_hash");
  const code = query.get("code");
  const accessToken = fragment.get("access_token");
  const refreshToken = fragment.get("refresh_token");
  if (query.has("error") || query.has("error_code") || fragment.has("error") || fragment.has("error_code")) {
    throw new Error("The authentication link is invalid or expired.");
  }

  let result;
  if (tokenHash) {
    if (!emailTypes.has(type)) throw new Error("Unsupported email confirmation type.");
    result = await auth.verifyOtp({ token_hash: tokenHash, type });
  } else if (code) {
    // Preserve the flow identifier before the page removes credentials from
    // the address bar. It selects the matching PKCE verifier in SDK storage.
    const flowId = query.get("sb_flow_id");
    result = await auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined);
    if (result.data?.redirectType === "recovery") type = "recovery";
  } else if (accessToken && refreshToken) {
    // Supabase's default templates return sessions in a browser-only fragment.
    result = await auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
  } else {
    throw new Error("Missing authentication token.");
  }
  if (result.error) throw result.error;

  const { data, error } = await auth.getUser();
  if (error || !data?.user) throw error ?? new Error("No verified user session.");
  return type === "invite" || type === "recovery" ? "/set-password" : "/dashboard";
}
