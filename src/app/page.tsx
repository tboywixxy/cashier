import Link from "next/link";
import Image from "next/image";
import { ArrowRight, Headset, ShieldCheck, UserCheck, Wallet } from "lucide-react";
import { getActor } from "@/lib/auth";
import loginStyles from "./login/login.module.css";
import styles from "./home.module.css";

export default async function Home() {
  const { actor } = await getActor();
  const adminHref = actor && (actor.role === "company_admin" || actor.role === "platform_admin")
    ? "/dashboard"
    : "/login?role=admin";

  return (
    <main className={loginStyles.page}>
      <section className={loginStyles.panel}>
        <div className={loginStyles.brand}>
          <Image
            src="/brand/e-dollar-mark.png"
            alt=""
            width={52}
            height={56}
            priority
          />
          <span>
            EDOLLAR<small>Group</small>
          </span>
        </div>
        <div className={loginStyles.content}>
          <h1>Who are you?</h1>
          <p>Select your role to continue to Cashier Records.</p>
          <div className={styles.roleList}>
            <Link href={adminHref} className={styles.roleCard}>
              <span className={styles.roleIcon} aria-hidden="true">
                <ShieldCheck size={22} />
              </span>
              <span className={styles.roleText}>
                <strong>Admin</strong>
                <span>Manage reports, balances, and team access</span>
              </span>
              <ArrowRight className={styles.roleArrow} size={18} aria-hidden="true" />
            </Link>
            <Link href="/confirmer" className={styles.roleCard}>
              <span className={styles.roleIcon} aria-hidden="true">
                <UserCheck size={22} />
              </span>
              <span className={styles.roleText}>
                <strong>Confirmer</strong>
                <span>Submit shift reports and Telecel sent to boss</span>
              </span>
              <ArrowRight className={styles.roleArrow} size={18} aria-hidden="true" />
            </Link>
            <Link href="/cashier" className={styles.roleCard}>
              <span className={styles.roleIcon} aria-hidden="true">
                <Wallet size={22} />
              </span>
              <span className={styles.roleText}>
                <strong>Cashier</strong>
                <span>Submit your shift report directly</span>
              </span>
              <ArrowRight className={styles.roleArrow} size={18} aria-hidden="true" />
            </Link>
            <Link href="/customer-care" className={styles.roleCard}>
              <span className={styles.roleIcon} aria-hidden="true">
                <Headset size={22} />
              </span>
              <span className={styles.roleText}>
                <strong>Customer Care</strong>
                <span>Submit MTN money sent to boss (2 per shift)</span>
              </span>
              <ArrowRight className={styles.roleArrow} size={18} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </section>
      <div className={loginStyles.art} aria-hidden="true" />
    </main>
  );
}
