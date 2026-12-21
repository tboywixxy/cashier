"use client";

import { useRef, useState, useTransition } from "react";
import { previewAccountDeletion } from "@/app/account-actions";
import { DeleteAccountForm } from "@/components/delete-account-form";
import type { DeletionPreview } from "@/lib/account-deletion";

export function DeleteAccountButton({ kind, targetId, pending }: { kind: "staff" | "company"; targetId: string; pending: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<DeletionPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, startTransition] = useTransition();

  function open() {
    setError(null);
    startTransition(async () => {
      const result = await previewAccountDeletion(kind, targetId);
      if (result.error || !result.preview) {
        setError(result.error ?? "Account deletion is unavailable.");
        return;
      }
      setPreview(result.preview);
      dialog.current?.showModal();
    });
  }

  const company = kind === "company";
  return <>
    <button type="button" className="textbtn danger-text" disabled={loading} aria-busy={loading} onClick={open}>
      {loading && <span className="button-spinner" aria-hidden="true" />}
      {loading ? "Loading deletion…" : pending ? "Continue deletion" : company ? "Delete company and team" : "Delete account"}
    </button>
    {error && <p className="form-warning" role="alert">{error}</p>}
    <dialog ref={dialog} className="confirm-dialog account-deletion-dialog" aria-labelledby={`delete-title-${targetId}`}>
      {preview && <div className="stack">
        <div className="account-deletion-dialog-header">
          <div><h2 id={`delete-title-${targetId}`}>{company ? "Delete company and team" : "Delete account"}</h2><strong>{preview.label}</strong></div>
          <button type="button" className="report-drawer-close" aria-label="Close deletion popup" onClick={() => dialog.current?.close()}>×</button>
        </div>
        {preview.completed ? <p>This deletion is complete.</p> : <>
          <p className="banner warn">{company ? "This permanently deletes the company and every account listed below, including all admins. " : "This permanently deletes this person’s sign-in account. "}Access is blocked as soon as deletion starts. This cannot be undone.</p>
          <p>Financial records and activity history are retained for reconciliation. Deleted accounts cannot sign in or be reactivated.</p>
          {preview.request_id && <p role="status">Deletion has started. Continue to finish any remaining accounts.</p>}
          <strong>{preview.members.length} account{preview.members.length === 1 ? "" : "s"} included</strong>
          <div className="tablewrap"><table className="table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th></tr></thead><tbody>
            {preview.members.map(member => <tr key={member.id}><td>{member.full_name}</td><td>{member.email}</td><td>{member.role.replaceAll("_", " ")}</td><td>{member.completed ? "Deleted" : "Will be deleted"}</td></tr>)}
          </tbody></table></div>
          <DeleteAccountForm preview={preview} />
        </>}
      </div>}
    </dialog>
  </>;
}
