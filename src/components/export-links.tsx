"use client";

import { useRef, useState } from "react";
import { Toast } from "@/components/toast";

const tables = [
  { id: "fundings", label: "Funds sent to confirmers" },
  { id: "receipts", label: "Previous receipt records" },
  { id: "allocations", label: "Funds sent to cashiers" },
  { id: "acknowledgements", label: "Previous cashier confirmations" },
  { id: "daily_reports", label: "Daily reports" },
  { id: "report_lines", label: "Daily report amounts" },
  { id: "balance_snapshots", label: "Recorded balance history" },
  { id: "corrections", label: "Amount corrections" },
  { id: "audit_events", label: "Activity history" },
  { id: "reconciliation_exclusion_events", label: "Reconciliation inclusion history" },
];

export function ExportLinks() {
  const [busy, setBusy] = useState<string | null>(null);
  const downloading = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function download(table: string) {
    if (downloading.current) return;
    downloading.current = true;
    setBusy(table);
    setError(null);
    setSuccess(null);
    try {
      const response = await fetch(`/api/export?table=${encodeURIComponent(table)}`);
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(typeof body?.error === "string" ? body.error : "Export failed. Please try again.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${table}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setSuccess(`${tables.find((item) => item.id === table)?.label ?? "Records"} downloaded.`);
    } catch (cause) {
      setError(cause instanceof TypeError ? "Connection lost. Check your internet and try again." : cause instanceof Error ? cause.message : "Export failed. Please try again.");
    } finally {
      downloading.current = false;
      setBusy(null);
    }
  }

  return (
    <>
      <Toast key={error ?? success ?? ""} error={error ?? undefined} success={success ?? undefined} />
      <p className="tiny">These exports contain all records, including transfers excluded from reconciliation. Export reconciliation exclusion events alongside transfer records to identify exclusions.</p>
      <div className="inline">
        {tables.map(({ id: table, label }) => (
          <button className="btn secondary small" type="button" key={table} disabled={busy !== null} aria-busy={busy === table} onClick={() => download(table)}>
            {busy === table && <span className="button-spinner" aria-hidden="true" />}
            {busy === table ? "Preparing…" : `${label} (CSV)`}
          </button>
        ))}
      </div>
    </>
  );
}
