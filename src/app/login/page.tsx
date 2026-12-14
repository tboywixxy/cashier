import Link from "next/link";
import { signIn } from "@/app/auth-actions";
import { Brand, Notice } from "@/components/ui";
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
        <Notice error={params.error} />
        <form action={signIn}>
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
          <div>
            <label htmlFor="password">Password</label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </div>
          <button className="btn">Sign in</button>
        </form>
        <p className="tiny">
          <Link href="/forgot-password">Forgot password?</Link>
        </p>
      </div>
    </main>
  );
}
