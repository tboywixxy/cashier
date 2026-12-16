"use client";

import Link from "next/link";
import { Toast } from "@/components/toast";
import { Brand } from "@/components/ui";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="dashboard-shell">
      <aside className="dashboard-sidebar">
        <Brand />
        <nav className="sidebar-nav" aria-label="Dashboard navigation">
          <Link className="sidebar-link" href="/dashboard">Overview</Link>
          <Link className="sidebar-link" href="/dashboard/cashiers">Cashiers</Link>
        </nav>
      </aside>
      <div className="dashboard-main">
        <header className="dashboard-topbar"><h1>Cashier Records</h1></header>
        <Toast error="We couldn’t load this page. Please try again." />
        <div className="dashboard-data-error">
          <p>We couldn’t load this page right now.</p>
          <button className="btn secondary small" type="button" onClick={reset}>Try again</button>
        </div>
      </div>
    </main>
  );
}
