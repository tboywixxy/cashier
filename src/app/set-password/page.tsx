import { redirect } from "next/navigation";
import { setPassword } from "@/app/auth-actions";
import { Brand, Notice } from "@/components/ui";
import { PasswordInput } from "@/components/password-input";
import { SubmitButton } from "@/components/submit-button";
import { createClient } from "@/lib/supabase/server";
export default async function SetPassword({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub)
    redirect(
      "/login?error=Please%20open%20your%20invitation%20or%20reset%20link",
    );
  const params = await searchParams;
  return (
    <main className="authwrap">
      <div className="authcard">
        <Brand />
        <h1>Set your password</h1>
        <p className="muted">Use at least 12 characters.</p>
        <Notice error={params.error} />
        <form action={setPassword}>
          <PasswordInput
            id="password"
            name="password"
            label="New password"
            minLength={12}
            autoComplete="new-password"
          />
          <PasswordInput
            id="confirm_password"
            name="confirm_password"
            label="Confirm password"
            minLength={12}
            autoComplete="new-password"
          />
          <SubmitButton pendingLabel="Saving password…">Save password</SubmitButton>
        </form>
      </div>
    </main>
  );
}
