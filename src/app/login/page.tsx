import Link from "next/link";
import { signIn } from "@/app/auth-actions";
import { Brand } from "@/components/ui";
import { PasswordInput } from "@/components/password-input";
import { SubmitButton } from "@/components/submit-button";
export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const params = await searchParams;
  return (
    <main className="authwrap">
      <div className="authcard">
        <Brand />
        <h1>Welcome back</h1>
        <p className="muted">Sign in to your team’s daily records.</p>
        {params.error && <div className="banner error" role="alert">{params.error}</div>}
        <form action={signIn} data-managed-submit>
          <div>
            <label htmlFor="email">Email address</label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
            />
          </div>
          <PasswordInput
            id="password"
            name="password"
            label="Password"
            autoComplete="current-password"
          />
          <SubmitButton pendingLabel="Signing in…">Sign in</SubmitButton>
        </form>
        <p className="tiny">
          <Link href="/forgot-password">Forgot password?</Link>
        </p>
      </div>
    </main>
  );
}
