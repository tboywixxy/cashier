"use client";

import { useId, useRef, useState, type ReactNode } from "react";

export function ConfirmForm({ action, message, children, className, transferDetails = false }: { action: (data: FormData) => void | Promise<void>; message: string; children: ReactNode; className?: string; transferDetails?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const submitter = useRef<HTMLButtonElement | HTMLInputElement | null>(null);
  const confirmed = useRef(false);
  const messageId = useId();
  const [details, setDetails] = useState<{ label: string; value: string }[]>([]);

  return <form ref={form} action={action} className={className} data-confirm-form onSubmit={(event) => {
    if (event.defaultPrevented) return;
    if (confirmed.current) {
      confirmed.current = false;
      return;
    }
    event.preventDefault();
    const button = (event.nativeEvent as SubmitEvent).submitter;
    submitter.current = button instanceof HTMLButtonElement || button instanceof HTMLInputElement ? button : null;
    if (transferDetails && form.current) {
      const data = new FormData(form.current);
      const selectedLabel = (name: string) => form.current?.querySelector<HTMLInputElement>(`input[name="${name}"]`)?.dataset.confirmLabel ?? "";
      const fields = [
        { label: "Amount", value: String(data.get("amount") ?? "") },
        { label: "Balance type", value: selectedLabel("balance_type_id") },
        { label: "Recipient", value: selectedLabel("confirmer_id") },
        { label: "Device, shift and cashier", value: selectedLabel("device_shift_assignment_id") },
        { label: "Business date", value: String(data.get("business_date") ?? "") },
      ];
      setDetails(fields.filter((field) => field.value));
    }
    dialog.current?.showModal();
  }}>
    {children}
    <dialog ref={dialog} className="confirm-dialog" aria-labelledby={messageId}>
      <h2 id={messageId}>{message}</h2>
      {details.length > 0 && <dl className="confirm-dialog-details">{details.map((detail) => <div key={detail.label}><dt>{detail.label}</dt><dd>{detail.value}</dd></div>)}</dl>}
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
