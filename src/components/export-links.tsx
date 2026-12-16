"use client";

import { useState } from "react";
import { Toast } from "@/components/toast";

const tables = [
  "fundings", "receipts", "allocations", "acknowledgements",
  "daily_reports", "report_lines", "balance_snapshots", "corrections", "audit_events",
];

export function ExportLinks() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function download(table: string) {
    setBusy(table);
    setError(null);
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
    } catch (cause) {
      setError(cause instanceof TypeError ? "Connection lost. Check your internet and try again." : cause instanceof Error ? cause.message : "Export failed. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Toast key={error ?? ""} error={error ?? undefined} />
      <div className="inline">
        {tables.map((table) => (
          <button className="btn secondary small" type="button" key={table} disabled={busy !== null} onClick={() => download(table)}>
            {busy === table ? "Preparing…" : `${table.replaceAll("_", " ")} CSV`}
          </button>
        ))}
      </div>
    </>
  );
}
