"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, X } from "lucide-react";

export type CashierReportItem = {
  id: string;
  date: string;
  shift: string;
  submittedAt: string;
  summary: string;
  notes: string;
  details: ReactNode;
  missing?: boolean;
};

export function CashierReportsList({ items }: { items: CashierReportItem[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selected = items.find((item) => item.id === selectedId);

  useEffect(() => {
    if (!selectedId) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedId(null);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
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
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <>
      <div className="report-list">
        <div className="report-list-header" aria-hidden="true"><span>Date</span><span>Report</span><span>Details</span><span>Submitted</span><span /></div>
        {items.map((item) => item.missing ? (
          <div key={item.id} className="report-list-row report-list-row-missing">
            <strong>{item.date}</strong>
            <span className="report-list-shift">No record inputted</span>
            <span className="report-list-summary">—</span>
            <span className="report-list-time">—</span>
            <span />
          </div>
        ) : (
          <button
            key={item.id}
            type="button"
            className="report-list-row"
            onClick={(event) => { triggerRef.current = event.currentTarget; setSelectedId(item.id); }}
            aria-label={`Open ${item.shift} report for ${item.date}`}
          >
            <strong>{item.date}</strong>
            <span className="report-list-shift">{item.shift}</span>
            <span className="report-list-summary">{item.summary}</span>
            <span className="report-list-time">{item.submittedAt}</span>
            <ArrowRight size={17} aria-hidden="true" />
          </button>
        ))}
      </div>
      {selected && (
        <div className="report-drawer-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedId(null); }}>
          <aside ref={drawerRef} className="report-drawer" role="dialog" aria-modal="true" aria-labelledby="report-drawer-title" onKeyDown={keepFocusInside}>
            <div className="report-drawer-header">
              <div><span className="eyebrow">{selected.shift} report</span><h2 id="report-drawer-title">{selected.date}</h2><p>{selected.submittedAt}</p></div>
              <button ref={closeRef} type="button" className="report-drawer-close" aria-label="Close report" onClick={() => setSelectedId(null)}><X size={20} /></button>
            </div>
            <div className="report-drawer-body">
              {selected.notes && <div className="report-drawer-notes"><strong>Notes</strong><p>{selected.notes}</p></div>}
              <h3>Balances</h3>
              {selected.details}
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
