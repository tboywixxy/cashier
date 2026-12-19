"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, X } from "lucide-react";

export type AllocationHistoryItem = {
  id: string; date: string; type: string; amount: string; reference: string; notes: string;
  cashier: string; direction?: "incoming" | "sent"; recordedAt: string; sentAt: string;
  timeIssue?: string | null; status: ReactNode; details: ReactNode;
};

export function AllocationHistoryList({ items }: { items: AllocationHistoryItem[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(items.length / 10));
  const currentPage = Math.min(page, pageCount - 1);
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
    <div className="confirmer-history-scroll" tabIndex={0} aria-label="Transfer history entries">
      <div className="tablewrap"><table className="table confirmer-history-table"><thead><tr><th>Business date</th><th>Type</th><th>Amount</th><th>Person / status</th><th>Details</th></tr></thead><tbody>
        {items.slice(currentPage * 10, currentPage * 10 + 10).map((item) => <tr key={item.id} className="transfer-history-row" onClick={(event) => { triggerRef.current = event.currentTarget.querySelector("button"); setSelectedId(item.id); }}>
          <td>{item.date}</td><td>{item.type}</td><td><strong>{item.amount}</strong></td>
          <td>{item.direction === "incoming" ? "From" : "To"} {item.cashier} · {item.status}</td>
          <td><button type="button" className="transfer-history-trigger" onClick={(event) => { event.stopPropagation(); triggerRef.current = event.currentTarget; setSelectedId(item.id); }} aria-label={`View transfer ${item.direction === "incoming" ? "from" : "to"} ${item.cashier}, ${item.type}, ${item.reference || item.date}`}>View details <ArrowRight size={16} aria-hidden="true" /></button></td>
        </tr>)}
      </tbody></table></div>
    </div>
    <nav className="activity-pagination confirmer-history-pagination" aria-label="Transfer history pages">
      <button className="btn secondary small activity-page-arrow" type="button" disabled={currentPage === 0} aria-label="Previous page" onClick={() => setPage(currentPage - 1)}><ArrowLeft size={17} /></button>
      <span aria-live="polite">{currentPage + 1} of {pageCount}</span>
      <button className="btn secondary small activity-page-arrow" type="button" disabled={currentPage + 1 >= pageCount} aria-label="Next page" onClick={() => setPage(currentPage + 1)}><ArrowRight size={17} /></button>
    </nav>
    {selected && <div className="report-drawer-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedId(null); }}>
      <aside ref={drawerRef} className="report-drawer transfer-history-drawer" role="dialog" aria-modal="true" aria-labelledby="allocation-history-title" onKeyDown={keepFocusInside}>
        <div className="report-drawer-header">
          <div><span className="eyebrow">{selected.direction === "incoming" ? "Incoming transfer details" : "Money sent details"}</span><h2 id="allocation-history-title">{selected.type} · {selected.amount}</h2><p>{selected.date} · {selected.direction === "incoming" ? "From" : "To"} {selected.cashier}</p></div>
          <button ref={closeRef} type="button" className="report-drawer-close" aria-label="Close transfer details" onClick={() => setSelectedId(null)}><X size={20} /></button>
        </div>
        <div className="report-drawer-body transfer-history-body">
          <dl className="transfer-history-facts">
            <div><dt>Status</dt><dd>{selected.status}</dd></div><div><dt>Recorded</dt><dd>{selected.recordedAt}</dd></div>
            <div><dt>Sent</dt><dd>{selected.sentAt}</dd></div><div><dt>{selected.direction === "incoming" ? "Sender" : "Cashier"}</dt><dd>{selected.cashier}</dd></div>
            {selected.reference && <div><dt>Reference</dt><dd>{selected.reference}</dd></div>}
          </dl>
          {selected.timeIssue && <p className="form-warning">{selected.timeIssue}</p>}
          {selected.notes && <div className="report-drawer-notes"><strong>Notes</strong><p>{selected.notes}</p></div>}
          {selected.details}
        </div>
      </aside>
    </div>}
  </>;
}
