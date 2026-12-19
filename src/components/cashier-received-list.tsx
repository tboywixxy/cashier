"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, X } from "lucide-react";

export type ReceivedTransfer = {
  id: string;
  type: string;
  amount: string;
  sender: string;
  reference: string;
  sent: string;
  date: string;
  deviceShift: string;
  timeIssue: string | null;
  notes: string;
  history: ReactNode;
};

export function CashierReceivedList({ items }: { items: ReceivedTransfer[] }) {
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
    const focusable = Array.from(drawerRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]'));
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  return <>
    <div className="cashier-received-list">{items.map((item) => <button key={item.id} type="button" className="cashier-received-row" onClick={(event) => { triggerRef.current = event.currentTarget; setSelectedId(item.id); }} aria-label={`View ${item.type} transfer of ${item.amount} from ${item.sender}`}>
      <span className="cashier-received-row-main"><strong>{item.type} | {item.amount}</strong><small>From {item.sender}</small></span>
      <span className="cashier-received-row-meta"><span className="badge neutral">Confirmed</span><ArrowRight size={17} aria-hidden="true" /></span>
    </button>)}</div>
    {selected && <div className="report-drawer-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedId(null); }}>
      <aside ref={drawerRef} className="report-drawer transfer-history-drawer" role="dialog" aria-modal="true" aria-labelledby="cashier-received-title" onKeyDown={keepFocusInside}>
        <div className="report-drawer-header"><div><span className="eyebrow">Money received</span><h2 id="cashier-received-title">{selected.type} | {selected.amount}</h2><p>From {selected.sender}</p></div><button ref={closeRef} type="button" className="report-drawer-close" aria-label="Close transfer details" onClick={() => setSelectedId(null)}><X size={20} /></button></div>
        <div className="report-drawer-body transfer-history-body">
          <dl className="transfer-history-facts"><div><dt>Status</dt><dd>Confirmed</dd></div><div><dt>Reference</dt><dd>{selected.reference || "Not provided"}</dd></div><div><dt>Sent</dt><dd>{selected.sent}</dd></div><div><dt>Business date</dt><dd>{selected.date}</dd></div><div><dt>Device and shift</dt><dd>{selected.deviceShift}</dd></div></dl>
          {selected.timeIssue && <p className="form-warning">{selected.timeIssue}</p>}
          {selected.notes && <div className="report-drawer-notes"><strong>Transfer note</strong><p>{selected.notes}</p></div>}
          <h3>Transfer history</h3>{selected.history}
        </div>
      </aside>
    </div>}
  </>;
}
