"use client";

import { useId, useRef, useState, useTransition, type FormEvent, type MouseEvent } from "react";
import { recordStaffDailyMoney } from "@/app/actions";
import { AmountInput } from "@/components/amount-input";
import { balanceCurrencySymbol, formatBalanceAmount } from "@/lib/amount-format";
import styles from "./confirmer.module.css";

export function CashierReportCells({ opening, received, spent, remaining, typeName, typeId, shiftId, day, returnTo, editable }: {
  opening?: string | null; received?: string; spent?: string | null; remaining?: string; typeName: string; typeId: string; shiftId: string; day: string; returnTo: string; editable: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const saveRequested = useRef(false);
  const id = useId();
  const symbol = balanceCurrencySymbol(typeName);
  function openEditor(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.currentTarget.blur();
    window.requestAnimationFrame(() => setEditing(true));
  }
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    if (!saveRequested.current) event.preventDefault();
    saveRequested.current = false;
  }
  function save() {
    if (saving || !formRef.current?.reportValidity()) return;
    saveRequested.current = true;
    formRef.current.requestSubmit();
    saveRequested.current = false;
  }
  function submitAction(formData: FormData) {
    startTransition(async () => {
      await recordStaffDailyMoney(formData);
      setEditing(false);
    });
  }
  return <>
    <td data-label="Opening balance">{editing ? <form ref={formRef} id={id} action={submitAction} data-managed-submit onSubmit={onSubmit}>
      <input type="hidden" name="shift_id" value={shiftId} />
      <input type="hidden" name="business_date" value={day} />
      <input type="hidden" name="balance_type_id" value={typeId} />
      <input type="hidden" name="return_to" value={returnTo} />
      <label className="sr-only" htmlFor={`${id}-opening`}>Opening balance ({symbol})</label>
      <AmountInput id={`${id}-opening`} name="opening" min="0" required defaultValue={opening ?? undefined} placeholder="0" />
    </form> : opening == null ? "—" : formatBalanceAmount(opening, typeName)}</td>
    <td data-label="Received from confirmer">{editing ? <>
      <label className="sr-only" htmlFor={`${id}-received`}>Received from confirmer ({symbol})</label>
      <AmountInput id={`${id}-received`} name="received" form={id} min="0" required defaultValue={received} className={styles.inlineInput} placeholder="0" />
    </> : received === undefined ? "—" : formatBalanceAmount(received, typeName)}</td>
    <td data-label="Money spent">{editing ? <>
      <label className="sr-only" htmlFor={`${id}-spent`}>Money spent ({symbol})</label>
      <AmountInput id={`${id}-spent`} name="spent" form={id} min="0" required defaultValue={spent ?? undefined} className={styles.inlineInput} placeholder="0" />
    </> : spent == null ? "—" : formatBalanceAmount(spent, typeName)}</td>
    <td data-label="Closing balance">{editing ? <>
      <label className="sr-only" htmlFor={`${id}-remaining`}>Closing balance ({symbol})</label>
      <AmountInput id={`${id}-remaining`} name="remaining" form={id} min="0" required defaultValue={remaining} className={styles.inlineInput} placeholder="0" />
    </> : remaining === undefined ? "—" : formatBalanceAmount(remaining, typeName)}</td>
    <td className={styles.actionCell}>{editable && (editing ? <span className={styles.reportActions}>
      <button type="button" className={`${styles.reportAction} ${styles.reportSave}`} disabled={saving} aria-busy={saving} onClick={save}>{saving && <span className="button-spinner" aria-hidden="true" />}{saving ? "Saving…" : "Save"}</button>
      <button type="button" className={`${styles.reportAction} ${styles.reportCancel}`} disabled={saving} onClick={() => setEditing(false)}>Cancel</button>
    </span>
      : <button type="button" className={styles.reportAction} onClick={openEditor}>{received === undefined ? "Add" : "Edit"}</button>)}</td>
  </>;
}
