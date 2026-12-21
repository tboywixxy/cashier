"use client";

import { useTransition } from "react";
import Link from "next/link";
import { Toast } from "@/components/toast";
import { Brand } from "@/components/ui";
import { DashboardShell } from "@/components/dashboard-shell";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  const [retrying, startTransition] = useTransition();
  return (
    <DashboardShell
      brand={<Brand />}
      navigation={<>
          <Link className="sidebar-link" href="/dashboard">Overview</Link>
          <Link className="sidebar-link" href="/dashboard/cashiers">Cashiers</Link>
      </>}
      footer={null}
    >
        <header className="dashboard-topbar"><h1>Cashier Records</h1></header>
        <Toast error="We couldn’t load this page. A recent transfer may already have been saved." />
        <div className="dashboard-data-error">
          <p>We couldn’t load this page right now. If you just submitted a transfer, check transfer history before submitting it again.</p>
          <button className="btn secondary small" type="button" disabled={retrying} aria-busy={retrying} onClick={() => startTransition(() => reset())}>
            {retrying && <span className="button-spinner" aria-hidden="true" />}
            {retrying ? "Trying again…" : "Try again"}
          </button>
        </div>
    </DashboardShell>
  );
}
