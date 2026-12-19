"use client";

import { useActionState, useId } from "react";
import { deleteAccount } from "@/app/account-actions";
import { SubmitButton } from "@/components/submit-button";
import type { DeletionPreview } from "@/lib/account-deletion";

export function DeleteAccountForm({ preview }: { preview: DeletionPreview }) {
  const [state, action] = useActionState(deleteAccount, { error: null, pending: false });
  const confirmationId = useId();
  return <form action={action} className="stack" data-managed-submit>
    <input type="hidden" name="kind" value={preview.kind} />
    <input type="hidden" name="target_id" value={preview.target_id} />
    {preview.target_ids.map(id => <input key={id} type="hidden" name="expected_id" value={id} />)}
    {state.error && <p role="alert" className={`banner ${state.pending ? "warn" : "error"}`}>{state.error}</p>}
    <div>
      <label htmlFor={confirmationId}>Type <strong>{preview.confirmation}</strong> to confirm</label>
      <input id={confirmationId} name="confirmation" required maxLength={254} autoComplete="off" spellCheck={false} />
    </div>
    <SubmitButton className="btn danger" pendingLabel="Deleting accounts…">
      {state.pending || preview.request_id ? "Continue deletion" : preview.kind === "company" ? "Permanently delete company and team" : "Permanently delete account"}
    </SubmitButton>
  </form>;
}
