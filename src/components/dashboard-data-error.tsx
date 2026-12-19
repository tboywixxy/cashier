"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Toast } from "@/components/toast";

export function DashboardDataError({ message }: { message: string }) {
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);
  return (
    <div className="dashboard-data-error">
      <Toast error={message} />
      <p>We couldn’t load this section right now.</p>
      <button className="btn secondary small" type="button" disabled={retrying} onClick={() => { setRetrying(true); router.refresh(); window.setTimeout(() => setRetrying(false), 1500); }}>
        {retrying && <span className="button-spinner" aria-hidden="true" />}
        {retrying ? "Trying again…" : "Try again"}
      </button>
    </div>
  );
}
