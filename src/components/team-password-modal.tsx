"use client";

import { useId, useRef } from "react";
import { changeOwnPassword, setInitialStaffPassword } from "@/app/actions";
import { PasswordInput } from "@/components/password-input";
import { SubmitButton } from "@/components/submit-button";

export function TeamPasswordModal({ name, staffId, own = false }: { name: string; staffId: string; own?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const passwordId = useId();
  const confirmId = useId();
  const title = own ? "Change password" : "Set initial password";

  return <>
    <button type="button" className="textbtn team-password-action" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>{title}</button>
    <dialog ref={dialog} className="confirm-dialog team-password-dialog" aria-labelledby={titleId}>
      <div className="account-deletion-dialog-header">
        <div><h2 id={titleId}>{title}</h2><p>{own ? "Set a new password for your account." : `Set the initial password for ${name}.`}</p></div>
        <button type="button" className="report-drawer-close" aria-label="Close password popup" onClick={() => dialog.current?.close()}>×</button>
      </div>
      <form action={own ? changeOwnPassword : setInitialStaffPassword} className="stack">
        {!own && <input type="hidden" name="staff_id" value={staffId} />}
        <div className="field"><PasswordInput id={passwordId} name="password" label="New password" autoComplete="new-password" minLength={12} maxLength={200} /></div>
        {own && <div className="field"><PasswordInput id={confirmId} name="confirm_password" label="Confirm new password" autoComplete="new-password" minLength={12} maxLength={200} /></div>}
        <div className="confirm-dialog-actions"><button type="button" className="btn secondary" onClick={() => dialog.current?.close()}>Cancel</button><SubmitButton pendingLabel="Saving…">Save password</SubmitButton></div>
      </form>
    </dialog>
  </>;
}
