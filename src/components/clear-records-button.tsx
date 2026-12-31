"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { Trash2 } from "lucide-react";
import { clearReportRecords, previewReportClear } from "@/app/dashboard/report-clear-actions";
import type { ReportClearPreview, ReportClearTarget } from "@/lib/report-clear";

const targetKey = (target: ReportClearTarget) => JSON.stringify([target.stage, target.day, target.period, target.personId, target.shiftId, target.seat]);

export function ClearRecordsButton({ targets }: { targets: ReportClearTarget[] }) {
  const [selected, setSelected] = useState("");
  const [target, setTarget] = useState<ReportClearTarget | null>(null);
  const chosen = targets.length === 1 ? targets[0] : targets.find(item => targetKey(item) === selected);
  const id = useId();
  return <div className="clear-records-control">
    {targets.length > 1 && <label htmlFor={id}>Records to clear<select id={id} value={selected} onChange={event => setSelected(event.target.value)}>
      <option value="">Choose staff and shift</option>
      {targets.map(item => <option key={targetKey(item)} value={targetKey(item)}>{item.label}</option>)}
    </select></label>}
    <button type="button" className="btn clear-records-trigger" aria-haspopup="dialog" disabled={!chosen} onClick={() => { if (chosen) setTarget(chosen); }}>
      <Trash2 size={16} aria-hidden="true" />Clear all records
    </button>
    {target && createPortal(<ClearRecordsDialog target={target} onClose={() => setTarget(null)} />, document.body)}
  </div>;
}

function ClearRecordsDialog({ target, onClose }: { target: ReportClearTarget; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const description = useId();
  const [preview, setPreview] = useState<ReportClearPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resubmitUrl, setResubmitUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [loading, startLoading] = useTransition();
  const [clearing, startClearing] = useTransition();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let active = true;
    startLoading(async () => {
      const result = await previewReportClear(target);
      if (!active) return;
      if (result.error) setError(result.error);
      else setPreview(result.preview ?? null);
    });
    return () => { active = false; element.close(); };
  }, [target]);
  const counts = preview?.counts ?? {};
  const total = Object.entries(counts).reduce((sum, [name, count]) => sum + (name === "device_shifts" ? 0 : count), 0);
  const claimed = target.stage === "cashier" && target.personId !== null;
  function clear() {
    if (!preview || loading || clearing) return;
    setError(null);
    startClearing(async () => {
      const result = await clearReportRecords(target, preview.version);
      if (result.error) { setError(result.error); setPreview(null); }
      else setResubmitUrl(result.resubmitUrl ?? null);
    });
  }
  return <dialog ref={dialog} className="confirm-dialog clear-records-dialog" aria-labelledby={heading} aria-describedby={description}
    onCancel={event => { if (clearing) event.preventDefault(); else onClose(); }}>
    <h2 id={heading}>{resubmitUrl ? "Records cleared" : "Clear all records?"}</h2>
    <p className="clear-records-scope"><strong>{target.label}</strong><span>{target.day} · {target.period === "morning" ? "Morning shift" : "Night shift"}</span></p>
    <p id={description}>{resubmitUrl
      ? "This submission has been reset. Staff can use this link to submit the report again for this date and shift."
      : target.stage === "cashier"
        ? "Clear the cashier name, all money types, reports, balances, and transfers sent to this device for this shift? The shift will be ready for a new submission."
        : target.stage === "confirmer"
          ? "Clear all money types, reports, money sent by admin, and this confirmer’s transfers to devices for this shift?"
          : "Clear this person’s name and all reported amounts in this staff tab for this shift?"}</p>
    {!resubmitUrl && <p className="tiny">Linked transfer totals will update. Other people’s submissions and other dates and shifts are kept. An audit copy is saved.</p>}
    {loading && <p role="status">Checking records…</p>}
    {preview && !loading && !resubmitUrl && total === 0 && !claimed && <p role="status">There are no records to clear.</p>}
    {error && <p className="banner error" role="alert">{error}</p>}
    {resubmitUrl && <div className="clear-records-link">
      <a className="btn secondary" href={resubmitUrl} target="_blank" rel="noreferrer">Open resubmission form</a>
      <button type="button" className="btn secondary" onClick={async () => {
        try { await navigator.clipboard.writeText(new URL(resubmitUrl, window.location.origin).href); setCopied(true); }
        catch { setError("Could not copy. Open the form and copy its address."); }
      }}>{copied ? "Link copied" : "Copy resubmission link"}</button>
    </div>}
    <div className="confirm-dialog-actions">
      <button type="button" className="btn secondary" autoFocus disabled={clearing} onClick={onClose}>{resubmitUrl ? "Done" : "Cancel"}</button>
      {!resubmitUrl && <button type="button" className="btn danger" disabled={!preview || loading || clearing || (total === 0 && !claimed)} aria-busy={clearing} onClick={clear}>
        {clearing && <span className="button-spinner" aria-hidden="true" />}{clearing ? "Clearing records…" : "Yes, clear all records"}
      </button>}
    </div>
  </dialog>;
}
