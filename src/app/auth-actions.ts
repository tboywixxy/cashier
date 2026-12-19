"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getActor } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getAuthRedirectUrl } from "@/lib/app-url.mjs";
import { email, errorMessage, InputError, required } from "@/lib/validation";

export async function signIn(form: FormData) {
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.signInWithPassword({
      email: email(form.get("email")),
      password: required(form.get("password"), "Password", 200),
    });
    if (error) throw error;
    const { actor, accessError } = await getActor(supabase);
    if (!actor) throw new InputError(accessError ?? "Please sign in again.");
    await supabase.rpc("touch_profile");
  } catch (error) {
    redirect(`/login?error=${encodeURIComponent(errorMessage(error))}`);
  }
  revalidatePath("/", "layout");
  redirect("/dashboard");
}
export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  revalidatePath("/", "layout");
  redirect("/login");
}
export async function requestReset(form: FormData) {
  try {
    const redirectTo = getAuthRedirectUrl();
    const supabase = await createClient();
    const { error } = await supabase.auth.resetPasswordForEmail(email(form.get("email")), {
      redirectTo,
    });
    if (error) throw error;
  } catch (error) {
    redirect(
      `/forgot-password?error=${encodeURIComponent(errorMessage(error))}`,
    );
  }
  redirect(
    "/forgot-password?success=If%20the%20account%20exists%2C%20a%20reset%20email%20is%20on%20its%20way",
  );
}
export async function setPassword(form: FormData) {
  try {
    const password = required(form.get("password"), "Password", 200);
    if (password.length < 12) throw new Error("Use at least 12 characters");
    if (password !== form.get("confirm_password"))
      throw new Error("Passwords do not match");
    const supabase = await createClient();
    const { data: claims } = await supabase.auth.getClaims();
    if (!claims?.claims?.sub)
      throw new Error(
        "The link has expired. Request a new invitation or reset link.",
      );
    const { error } = await supabase.auth.updateUser({ password });
    if (error) throw error;
  } catch (error) {
    redirect(`/set-password?error=${encodeURIComponent(errorMessage(error))}`);
  }
  revalidatePath("/", "layout");
  redirect("/dashboard");
}
