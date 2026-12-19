"use client";

import { useId, useRef, type ReactNode } from "react";

export function ConfirmForm({ action, message, children, className }: { action: (data: FormData) => void | Promise<void>; message: string; children: ReactNode; className?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const submitter = useRef<HTMLButtonElement | HTMLInputElement | null>(null);
  const confirmed = useRef(false);
  const messageId = useId();

  return <form ref={form} action={action} className={className} data-confirm-form onSubmit={(event) => {
    if (confirmed.current) {
      confirmed.current = false;
      return;
    }
    event.preventDefault();
    const button = (event.nativeEvent as SubmitEvent).submitter;
    submitter.current = button instanceof HTMLButtonElement || button instanceof HTMLInputElement ? button : null;
    dialog.current?.showModal();
  }}>
    {children}
    <dialog ref={dialog} className="confirm-dialog" aria-labelledby={messageId}>
      <h2 id={messageId}>{message}</h2>
      <div className="confirm-dialog-actions">
        <button type="button" className="btn secondary" autoFocus onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="button" className="btn" onClick={() => {
          dialog.current?.close();
          confirmed.current = true;
          if (form.current) form.current.dataset.confirmed = "true";
          form.current?.requestSubmit(submitter.current ?? undefined);
          confirmed.current = false;
          if (form.current) delete form.current.dataset.confirmed;
        }}>Confirm</button>
      </div>
    </dialog>
  </form>;
}
