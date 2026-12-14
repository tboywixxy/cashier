import { redirect } from "next/navigation";
import { setPassword } from "@/app/auth-actions";
import { Brand, Notice } from "@/components/ui";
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
          <div>
            <label htmlFor="password">New password</label>
            <input
              id="password"
              name="password"
              type="password"
              minLength={12}
              autoComplete="new-password"
              required
            />
          </div>
          <div>
            <label htmlFor="confirm_password">Confirm password</label>
            <input
              id="confirm_password"
              name="confirm_password"
              type="password"
              minLength={12}
              autoComplete="new-password"
              required
            />
          </div>
          <button className="btn">Save password</button>
        </form>
      </div>
    </main>
  );
}
