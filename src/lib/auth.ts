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

export async function getActor() {
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  if (authError || !claims?.claims?.sub)
    return { supabase, actor: null as Actor | null };
  const { data: actor } = await supabase
    .from("profiles")
    .select("id,company_id,full_name,email,role,active")
    .eq("id", claims.claims.sub)
    .single();
  return { supabase, actor: actor?.active ? (actor as Actor) : null };
}

export async function requireActor(roles?: Role[]) {
  const result = await getActor();
  if (!result.actor) redirect("/login");
  if (roles && !roles.includes(result.actor.role))
    throw new Error("This action is not available to your role");
  return { supabase: result.supabase, actor: result.actor };
}
