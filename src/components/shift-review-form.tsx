"use client";

import { useId, useState } from "react";
import { reviewDeviceShift } from "@/app/actions";
import { ConfirmForm } from "@/components/confirm-form";
import { SubmitButton } from "@/components/submit-button";
import { missingReviewNotes, reviewApprovalDisabled } from "@/lib/shift-review-readiness.mjs";

export type ShiftReviewRow = {
  id: string;
  name: string;
  expected: string | null;
  actual: string | null;
  difference: string | null;
  needsNote: boolean;
  opening: string | null;
  received: string | null;
  reported: string | null;
};

export function ShiftReviewForm({ shiftId, returnTo, rows, blockedReason, hasExclusions }: {
  shiftId: string;
  returnTo: string;
  rows: ShiftReviewRow[];
  blockedReason: string | null;
  hasExclusions: boolean;
}) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [acknowledged, setAcknowledged] = useState(false);
  const messageId = useId();
  const missingNotes = missingReviewNotes(rows, notes);
  const disabled = reviewApprovalDisabled(blockedReason, rows, notes, hasExclusions, acknowledged);

  return <ConfirmForm action={reviewDeviceShift} message="Approve this shift with the reviewed balances?" className="shift-review-form">
    <input type="hidden" name="return_to" value={returnTo} />
    <input type="hidden" name="shift_id" value={shiftId} />
    {rows.map((row) => <div key={row.id} className="shift-review-item">
      <input type="hidden" name="balance_type_id" value={row.id} />
      <input type="hidden" name={`expected_${row.id}`} value={row.expected ?? ""} />
      <input type="hidden" name={`actual_${row.id}`} value={row.actual ?? ""} />
      <input type="hidden" name={`opening_${row.id}`} value={row.opening ?? ""} />
      <input type="hidden" name={`received_${row.id}`} value={row.received ?? ""} />
      <input type="hidden" name={`reported_${row.id}`} value={row.reported ?? ""} />
      {row.needsNote && <>
        <label htmlFor={`review-note-${shiftId}-${row.id}`}><strong>{row.name}</strong> {row.difference === null ? "— previous balance unavailable" : `— difference ${row.difference}`}: explain your review</label>
        <textarea id={`review-note-${shiftId}-${row.id}`} name={`review_note_${row.id}`} maxLength={500} required value={notes[row.id] ?? ""} onChange={(event) => setNotes((current) => ({ ...current, [row.id]: event.target.value }))} />
      </>}
    </div>)}
    {hasExclusions && <label className="transfer-confirm-label"><input type="checkbox" name="exclusions_ack" value="yes" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} /><span>I reviewed the excluded transfers and understand this approval compares the recorded operational amounts.</span></label>}
    <label>Overall review note (optional)<textarea name="note" maxLength={500} /></label>
    <p id={messageId} className={blockedReason ? "form-warning" : "tiny"} role={blockedReason ? "status" : undefined}>
      {blockedReason ?? (missingNotes.length ? `Add an explanation of at least 12 characters and two words for each difference (${missingNotes.length} remaining).` : hasExclusions && !acknowledged ? "Acknowledge the excluded transfers to continue." : "Figures will be checked again when you approve.")}
    </p>
    <SubmitButton pendingLabel="Approving shift…" disabled={disabled} aria-describedby={messageId}>Approve shift</SubmitButton>
  </ConfirmForm>;
}
