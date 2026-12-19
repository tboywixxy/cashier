import type { SupabaseClient } from "@supabase/supabase-js";

type CallbackAuth = Pick<SupabaseClient["auth"], "verifyOtp" | "exchangeCodeForSession" | "setSession" | "getUser">;
export function completeAuthCallback(auth: CallbackAuth, callbackUrl: string): Promise<"/set-password" | "/dashboard">;
