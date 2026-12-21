"use client";

import { useId, useRef, useState, useTransition, type MouseEvent, type FormEvent } from "react";
import { AmountInput } from "@/components/amount-input";
import { balanceCurrencySymbol, formatBalanceAmount } from "@/lib/amount-format";
import { correctOwnAllocation, recordStaffDailyMoney } from "@/app/actions";
import styles from "./confirmer.module.css";

export function ReportCells({ openingBalance, amountReceived, sentToCashiers, amountLeft, typeName, typeId, day, shift, saved, editable = true }: {
  openingBalance?: string | null; amountReceived?: string; sentToCashiers: string; amountLeft?: string; typeName: string; typeId: string; day: string; shift: string; saved: boolean; editable?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, startTransition] = useTransition();
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const saveRequested = useRef(false);
  const symbol = balanceCurrencySymbol(typeName);
  function openEditor(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.currentTarget.blur();
    window.requestAnimationFrame(() => setEditing(true));
  }
  function submitOnlyAfterSave(event: FormEvent<HTMLFormElement>) {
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
    <td data-label="Opening balance">
      {editing ? <form ref={formRef} id={id} action={submitAction} data-managed-submit onSubmit={submitOnlyAfterSave}>
        <input type="hidden" name="business_date" value={day} />
        <input type="hidden" name="period" value={shift} />
        <input type="hidden" name="balance_type_id" value={typeId} />
        <input type="hidden" name="return_to" value={`/dashboard?shift=${shift}`} />
        <label className="sr-only" htmlFor={`${id}-opening`}>Opening balance ({symbol})</label>
        <AmountInput id={`${id}-opening`} name="opening" required min="0" defaultValue={openingBalance ?? undefined} placeholder="0" />
      </form> : openingBalance == null ? "—" : formatBalanceAmount(openingBalance, typeName)}
    </td>
    <td data-label="Received from boss">{editing ? <>
      <label className="sr-only" htmlFor={`${id}-received`}>Received from boss ({symbol})</label>
      <AmountInput id={`${id}-received`} name="received" form={id} required min="0" defaultValue={amountReceived} className={styles.inlineInput} placeholder="0" />
    </> : amountReceived === undefined ? "—" : formatBalanceAmount(amountReceived, typeName)}</td>
    <td data-label="Sent to cashiers">{sentToCashiers}</td>
    <td data-label="Closing balance">{editing ? <>
      <label className="sr-only" htmlFor={`${id}-left`}>Closing balance ({symbol})</label>
      <AmountInput id={`${id}-left`} name="remaining" form={id} min="0" required defaultValue={amountLeft} className={styles.inlineInput} placeholder="0" />
    </> : amountLeft === undefined ? "—" : formatBalanceAmount(amountLeft, typeName)}</td>
    <td className={styles.actionCell}>{editable && (editing ? <span className={styles.reportActions}>
      <button type="button" className={`${styles.reportAction} ${styles.reportSave}`} disabled={saving} aria-busy={saving} onClick={save}>{saving && <span className="button-spinner" aria-hidden="true" />}{saving ? "Saving…" : "Save"}</button>
      <button type="button" className={`${styles.reportAction} ${styles.reportCancel}`} disabled={saving} onClick={() => setEditing(false)}>Cancel</button>
    </span>
      : <button type="button" className={styles.reportAction} onClick={openEditor}>{saved ? "Edit" : "Add"}</button>)}</td>
  </>;
}

export function SentAmountCell({ id: allocationId, amount, typeName, day, shift, deviceId, editable = true }: {
  id: string; amount: string; typeName: string; day: string; shift: string; deviceId: string; editable?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const saveRequested = useRef(false);
  function openEditor(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.currentTarget.blur();
    window.requestAnimationFrame(() => setEditing(true));
  }
  function submitOnlyAfterSave(event: FormEvent<HTMLFormElement>) {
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
      await correctOwnAllocation(formData);
      setEditing(false);
    });
  }
  return <td className={styles.sentCell} data-label="Reported sent">{editing ?
    <form ref={formRef} action={submitAction} className={styles.inlineEdit} data-managed-submit onSubmit={submitOnlyAfterSave}>
      <input type="hidden" name="allocation_id" value={allocationId} />
      <input type="hidden" name="business_date" value={day} />
      <input type="hidden" name="return_to" value={`/dashboard?device=${deviceId}&shift=${shift}`} />
      <label className="sr-only" htmlFor={`sent-${allocationId}`}>Reported sent ({balanceCurrencySymbol(typeName)})</label>
      <AmountInput id={`sent-${allocationId}`} name="amount" required min="0.01" defaultValue={amount} />
      <input type="hidden" name="reason" value="Corrected reported sent amount" />
      <button type="button" disabled={saving} aria-busy={saving} onClick={save}>{saving && <span className="button-spinner" aria-hidden="true" />}{saving ? "Saving…" : "Save"}</button>
    </form> : <span className={styles.inlineEdit}>
      {formatBalanceAmount(amount, typeName)}
      {editable && <button type="button" onClick={openEditor}>Edit</button>}
    </span>}</td>;
}
