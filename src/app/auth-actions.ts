"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { email, errorMessage, required } from "@/lib/validation";

export async function signIn(form: FormData) {
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: email(form.get("email")),
    password: required(form.get("password"), "Password", 200),
  });
  if (error) redirect(`/login?error=${encodeURIComponent(error.message)}`);
  await supabase.rpc("touch_profile");
  redirect("/dashboard");
}
export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
export async function requestReset(form: FormData) {
  try {
    const supabase = await createClient();
    await supabase.auth.resetPasswordForEmail(email(form.get("email")), {
      redirectTo: `${process.env.NEXT_PUBLIC_APP_URL}/auth/confirm`,
    });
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
  redirect("/dashboard");
}
