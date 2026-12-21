import Link from "next/link";
import { requestReset } from "@/app/auth-actions";
import { SubmitButton } from "@/components/submit-button";
import { Brand, Notice } from "@/components/ui";
export default async function Forgot({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; success?: string }>;
}) {
  const params = await searchParams;
  return (
    <main className="authwrap">
      <div className="authcard">
        <Brand />
        <h1>Reset your password</h1>
        <p className="muted">We’ll email a link to your invited address.</p>
        <Notice {...params} />
        <form action={requestReset}>
          <div>
            <label htmlFor="email">Email address</label>
            <input id="email" name="email" type="email" required />
          </div>
          <SubmitButton pendingLabel="Sending reset link…">Send reset link</SubmitButton>
        </form>
        <p className="tiny">
          <Link href="/login">Back to sign in</Link>
        </p>
      </div>
    </main>
  );
}
