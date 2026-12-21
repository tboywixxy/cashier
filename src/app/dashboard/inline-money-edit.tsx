"use client";

import { useId, useRef, useState, type MouseEvent, type FormEvent } from "react";
import { AmountInput } from "@/components/amount-input";
import { balanceCurrencySymbol, formatBalanceAmount } from "@/lib/amount-format";
import { correctOwnAllocation, recordStaffDailyMoney } from "@/app/actions";
import styles from "./confirmer.module.css";

export function ReportCells({ amountReceived, amountLeft, typeName, typeId, day, shift, saved }: {
  amountReceived?: string; amountLeft?: string; typeName: string; typeId: string; day: string; shift: string; saved: boolean;
}) {
  const [editing, setEditing] = useState(false);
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
  return <>
    <td>
      {editing ? <form ref={formRef} id={id} action={recordStaffDailyMoney} data-managed-submit onSubmit={submitOnlyAfterSave}>
        <input type="hidden" name="business_date" value={day} />
        <input type="hidden" name="period" value={shift} />
        <input type="hidden" name="balance_type_id" value={typeId} />
        <input type="hidden" name="return_to" value={`/dashboard?shift=${shift}`} />
        <label className="sr-only" htmlFor={`${id}-received`}>Received from boss ({symbol})</label>
        <AmountInput id={`${id}-received`} name="received" required min="0" defaultValue={amountReceived} placeholder="0" />
      </form> : amountReceived === undefined ? "—" : formatBalanceAmount(amountReceived, typeName)}
    </td>
    <td>{editing ? <>
      <label className="sr-only" htmlFor={`${id}-left`}>Money left after sending ({symbol})</label>
      <AmountInput id={`${id}-left`} name="remaining" form={id} min="0" required defaultValue={amountLeft} className={styles.inlineInput} placeholder="0" />
    </> : amountLeft === undefined ? "—" : formatBalanceAmount(amountLeft, typeName)}</td>
    <td>{editing ? <button type="button" className={styles.reportAction} onClick={() => {
      saveRequested.current = true;
      formRef.current?.requestSubmit();
      saveRequested.current = false;
    }}>Save</button>
      : <button type="button" className={styles.reportAction} onClick={openEditor}>{saved ? "Edit" : "Add"}</button>}</td>
  </>;
}

export function SentAmountCell({ id: allocationId, amount, typeName, day, shift, deviceId }: {
  id: string; amount: string; typeName: string; day: string; shift: string; deviceId: string;
}) {
  const [editing, setEditing] = useState(false);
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
  return <td className={styles.sentCell}>{editing ?
    <form ref={formRef} action={correctOwnAllocation} className={styles.inlineEdit} data-managed-submit onSubmit={submitOnlyAfterSave}>
      <input type="hidden" name="allocation_id" value={allocationId} />
      <input type="hidden" name="business_date" value={day} />
      <input type="hidden" name="return_to" value={`/dashboard?device=${deviceId}&shift=${shift}`} />
      <label className="sr-only" htmlFor={`sent-${allocationId}`}>Reported sent ({balanceCurrencySymbol(typeName)})</label>
      <AmountInput id={`sent-${allocationId}`} name="amount" required min="0.01" defaultValue={amount} />
      <input type="hidden" name="reason" value="Corrected reported sent amount" />
      <button type="button" onClick={() => {
        saveRequested.current = true;
        formRef.current?.requestSubmit();
        saveRequested.current = false;
      }}>Save</button>
    </form> : <span className={styles.inlineEdit}>
      {formatBalanceAmount(amount, typeName)}
      <button type="button" onClick={openEditor}>Edit</button>
    </span>}</td>;
}
