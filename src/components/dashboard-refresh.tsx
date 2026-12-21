"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";

export function DashboardRefresh() {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();

  return <button className="dashboard-refresh" type="button" disabled={refreshing} aria-busy={refreshing} aria-label={refreshing ? "Refreshing dashboard" : "Refresh dashboard"} onClick={() => startTransition(() => router.refresh())}>
    {refreshing ? <span className="button-spinner" aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
    <small>{refreshing ? "Refreshing…" : "Refresh"}</small>
  </button>;
}
