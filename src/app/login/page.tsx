import Link from "next/link";
import { signIn } from "@/app/auth-actions";
import Image from "next/image";
import { ArrowRight, Mail } from "lucide-react";
import styles from "./login.module.css";
import { PasswordInput } from "@/components/password-input";
import { SubmitButton } from "@/components/submit-button";
export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const params = await searchParams;
  return (
    <main className={styles.page}>
      <section className={styles.panel}>
        <div className={styles.brand}>
          <Image
            src="/brand/e-dollar-mark.png"
            alt=""
            width={52}
            height={56}
            priority
          />
          <span>
            E-Dollar<small>Group</small>
          </span>
        </div>
        <div className={styles.content}>
          <h1>Welcome back</h1>
          <p>Sign in to access Cashier Records.</p>
          {params.error && (
            <div className="banner error" role="alert">
              {params.error}
            </div>
          )}
          <form action={signIn} data-managed-submit>
            <div>
              <label htmlFor="email">Email address</label>
              <div className={styles.field}>
                <Mail size={19} aria-hidden="true" />
                <input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@company.com"
                  required
                />
              </div>
            </div>
            <PasswordInput
              id="password"
              name="password"
              label="Password"
              autoComplete="current-password"
              placeholder="Enter your password"
              recoveryLink={
                <Link href="/forgot-password">Forgot password?</Link>
              }
            />
            <SubmitButton pendingLabel="Signing in…">
              Sign in <ArrowRight size={18} aria-hidden="true" />
            </SubmitButton>
          </form>
        </div>
      </section>
      <div className={styles.art} aria-hidden="true" />
    </main>
  );
}
