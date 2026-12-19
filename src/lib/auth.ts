import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export type Role = "platform_admin" | "company_admin" | "confirmer" | "cashier";
export type Actor = {
  id: string;
  company_id: string | null;
  full_name: string;
  email: string;
  role: Role;
  active: boolean;
};

export async function getActor(client?: Awaited<ReturnType<typeof createClient>>) {
  const supabase = client ?? await createClient();
  const denied = (accessError: string) => ({ supabase, actor: null as Actor | null, accessError });
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  if (authError || !claims?.claims?.sub)
    return denied("Your sign-in session could not be verified. Please sign in again and allow cookies for this site.");
  const { data: actor, error: profileError } = await supabase
    .from("profiles")
    .select("id,company_id,full_name,email,role,active")
    .eq("id", claims.claims.sub)
    .maybeSingle();
  if (profileError)
    return denied("We couldn’t load your staff profile. Please try again or contact your company administrator.");
  if (!actor)
    return denied("Your email and password were accepted, but this account has no staff profile. Sign in with your invited staff address or ask your company administrator for help.");
  if (!actor.active)
    return denied("Your staff account is inactive. Please contact your company administrator.");
  return { supabase, actor: actor as Actor, accessError: null };
}

export async function requireActor(roles?: Role[]) {
  const result = await getActor();
  if (!result.actor) redirect(`/login?error=${encodeURIComponent(result.accessError ?? "Please sign in to continue.")}`);
  if (roles && !roles.includes(result.actor.role))
    throw new Error("This action is not available to your role");
  return { supabase: result.supabase, actor: result.actor };
}
