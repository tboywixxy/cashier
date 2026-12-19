"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, X } from "lucide-react";

export type TransferHistoryItem = {
  id: string;
  kind: "funding" | "allocation";
  from: string;
  to: string;
  device?: string;
  balance: string;
  amount: string;
  reference: string;
  status: ReactNode;
  sentAt: string;
  timeIssue?: string | null;
  details: ReactNode;
};

export function TransferHistoryList({ items }: { items: TransferHistoryItem[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = items.find((item) => item.id === selectedId);
  const drawerRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!selectedId) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setSelectedId(null); };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      triggerRef.current?.focus();
    };
  }, [selectedId]);

  function keepFocusInside(event: React.KeyboardEvent<HTMLElement>) {
    if (event.key !== "Tab" || !drawerRef.current) return;
    const focusable = Array.from(drawerRef.current.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary, a[href]',
    ));
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  return <>
    <div className="tablewrap"><table className="table"><thead><tr><th>From</th><th>To</th><th>Balance</th><th>Amount</th><th>Reference</th><th>Status</th><th>Sent time</th><th>History</th></tr></thead><tbody>
      {items.map((item) => <tr key={item.id} className="transfer-history-row" onClick={(event) => { triggerRef.current = event.currentTarget.querySelector("button"); setSelectedId(item.id); }}>
        <td>{item.from}</td>
        <td>{item.to}{item.device && <small> ({item.device})</small>}</td>
        <td>{item.balance}</td>
        <td>{item.amount}</td>
        <td>{item.reference || "-"}</td>
        <td>{item.status}</td>
        <td>{item.sentAt}{item.timeIssue && <p className="form-warning">{item.timeIssue}</p>}</td>
        <td><button type="button" className="transfer-history-trigger" onClick={(event) => { event.stopPropagation(); triggerRef.current = event.currentTarget; setSelectedId(item.id); }} aria-label={`View history for ${item.balance} transfer from ${item.from} to ${item.to}${item.reference ? `, reference ${item.reference}` : ""}`}>View history <ArrowRight size={16} aria-hidden="true" /></button></td>
      </tr>)}
    </tbody></table></div>
    {selected && <div className="report-drawer-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedId(null); }}>
      <aside ref={drawerRef} className="report-drawer transfer-history-drawer" role="dialog" aria-modal="true" aria-labelledby="transfer-history-title" onKeyDown={keepFocusInside}>
        <div className="report-drawer-header">
          <div><span className="eyebrow">{selected.kind === "funding" ? "Boss → confirmer" : "Confirmer → cashier"}</span><h2 id="transfer-history-title">{selected.balance} · {selected.amount}</h2><p>{selected.from} → {selected.to}</p></div>
          <button ref={closeRef} type="button" className="report-drawer-close" aria-label="Close transfer history" onClick={() => setSelectedId(null)}><X size={20} /></button>
        </div>
        <div className="report-drawer-body transfer-history-body">
          <dl className="transfer-history-facts">
            <div><dt>Direction</dt><dd>{selected.kind === "funding" ? "Boss → confirmer" : "Confirmer → cashier"}</dd></div>
            <div><dt>Status</dt><dd>{selected.status}</dd></div>
            <div><dt>Sent</dt><dd>{selected.sentAt}</dd></div>
            {selected.device && <div><dt>Device</dt><dd>{selected.device}</dd></div>}
            {selected.reference && <div><dt>Reference</dt><dd>{selected.reference}</dd></div>}
          </dl>
          {selected.timeIssue && <p className="form-warning">{selected.timeIssue}</p>}
          <h3>Record history</h3>
          {selected.details}
        </div>
      </aside>
    </div>}
  </>;
}
