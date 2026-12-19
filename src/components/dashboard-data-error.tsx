"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Toast } from "@/components/toast";

export function DashboardDataError({ message, transferSaved = false }: { message: string; transferSaved?: boolean }) {
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);
  return (
    <div className="dashboard-data-error">
      <Toast error={transferSaved ? "Transfer saved, but the dashboard could not refresh." : `The dashboard could not refresh: ${message}`} />
      <p>{transferSaved ? "Your transfer was saved. Try refreshing the dashboard to see the updated balance." : "We couldn’t load this section. If you just submitted a transfer, it may already be saved. Check transfer history before submitting again."}</p>
      <button className="btn secondary small" type="button" disabled={retrying} onClick={() => { setRetrying(true); router.refresh(); window.setTimeout(() => setRetrying(false), 1500); }}>
        {retrying && <span className="button-spinner" aria-hidden="true" />}
        {retrying ? "Trying again…" : "Try again"}
      </button>
    </div>
  );
}
