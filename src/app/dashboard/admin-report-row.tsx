"use client";

import { useId, useRef, useState, useTransition, type FormEvent, type MouseEvent } from "react";
import { adminAcceptReportDifference, adminEditStaffReport, adminToggleReportStrikethrough } from "@/app/actions";
import { AmountInput } from "@/components/amount-input";
import { balanceCurrencySymbol } from "@/lib/amount-format";
import styles from "./reconciliation.module.css";

export function AdminReportRow({
  stage,
  day,
  period,
  personId,
  shiftId,
  typeId,
  typeName,
  returnTo,
  openingRaw,
  openingDisplay,
  sentRaw,
  sentDisplay,
  receivedRaw,
  receivedDisplay,
  outgoingDisplay,
  spentRaw,
  spentDisplay,
  expectedDisplay,
  remainingRaw,
  remainingDisplay,
  differenceDisplay,
  hasBalanceDifference,
  accepted,
  struck,
  receiptClass,
  balanceClass,
  editable,
}: {
  stage: "confirmer" | "cashier";
  day: string;
  period: string;
  personId: string;
  shiftId?: string;
  typeId: string;
  typeName: string;
  returnTo: string;
  openingRaw?: string | null;
  openingDisplay: string;
  sentRaw: string;
  sentDisplay: string;
  receivedRaw?: string;
  receivedDisplay: string;
  outgoingDisplay?: string;
  spentRaw?: string | null;
  spentDisplay?: string;
  expectedDisplay: string;
  remainingRaw?: string;
  remainingDisplay: string;
  differenceDisplay: string;
  hasBalanceDifference: boolean;
  accepted: boolean;
  struck: boolean;
  receiptClass: string;
  balanceClass: string;
  editable: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, startTransition] = useTransition();
  const [accepting, startAcceptTransition] = useTransition();
  const [striking, startStrikeTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const saveRequested = useRef(false);
  const id = useId();
  const symbol = balanceCurrencySymbol(typeName);
  const busy = saving || accepting || striking;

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
    if (busy || !formRef.current?.reportValidity()) return;
    saveRequested.current = true;
    formRef.current.requestSubmit();
    saveRequested.current = false;
  }
  function submitAction(formData: FormData) {
    startTransition(async () => {
      await adminEditStaffReport(formData);
      setEditing(false);
    });
  }
  function acceptDifference() {
    if (busy) return;
    const data = new FormData();
    data.set("stage", stage);
    data.set("business_date", day);
    data.set("period", period);
    data.set("person_id", personId);
    if (shiftId) data.set("shift_id", shiftId);
    data.set("balance_type_id", typeId);
    data.set("return_to", returnTo);
    startAcceptTransition(async () => {
      await adminAcceptReportDifference(data);
      setEditing(false);
    });
  }
  function toggleStrikethrough() {
    if (busy) return;
    const data = new FormData();
    data.set("stage", stage);
    data.set("business_date", day);
    data.set("period", period);
    data.set("person_id", personId);
    if (shiftId) data.set("shift_id", shiftId);
    data.set("balance_type_id", typeId);
    data.set("struck", String(!struck));
    data.set("return_to", returnTo);
    startStrikeTransition(async () => {
      await adminToggleReportStrikethrough(data);
      setEditing(false);
    });
  }

  return (
    <>
      <td className={styles.number} data-label={stage === "confirmer" ? "Confirmer reported opening balance" : "Cashier reported opening balance"}>
        {editing ? (
          <form ref={formRef} id={id} action={submitAction} data-managed-submit onSubmit={onSubmit}>
            <input type="hidden" name="stage" value={stage} />
            <input type="hidden" name="business_date" value={day} />
            <input type="hidden" name="period" value={period} />
            <input type="hidden" name="person_id" value={personId} />
            {shiftId && <input type="hidden" name="shift_id" value={shiftId} />}
            <input type="hidden" name="balance_type_id" value={typeId} />
            <input type="hidden" name="return_to" value={returnTo} />
            <label className="sr-only" htmlFor={`${id}-opening`}>{stage === "confirmer" ? "Confirmer reported opening balance" : "Cashier reported opening balance"} ({symbol})</label>
            <AmountInput id={`${id}-opening`} name="opening" min="0" defaultValue={openingRaw ?? undefined} className={styles.editInput} placeholder="0" />
          </form>
        ) : openingDisplay}
      </td>
      <td className={`${styles.number} ${editing ? "" : receiptClass}`} data-label={stage === "confirmer" ? "Admin sent" : "Confirmer reported sent"}>
        {editing ? (
          <>
            <label className="sr-only" htmlFor={`${id}-sent`}>{stage === "confirmer" ? "Admin sent" : "Confirmer reported sent"} ({symbol})</label>
            <AmountInput id={`${id}-sent`} name="sent" form={id} min="0" defaultValue={sentRaw} className={styles.editInput} placeholder="0" />
          </>
        ) : sentDisplay}
      </td>
      <td className={`${styles.number} ${editing ? "" : receiptClass}`} data-label={stage === "confirmer" ? "Confirmer reported received" : "Cashier reported received"}>
        {editing ? (
          <>
            <label className="sr-only" htmlFor={`${id}-received`}>{stage === "confirmer" ? "Confirmer reported received" : "Cashier reported received"} ({symbol})</label>
            <AmountInput id={`${id}-received`} name="received" form={id} min="0" defaultValue={receivedRaw} className={styles.editInput} placeholder="0" />
          </>
        ) : receivedDisplay}
      </td>
      {stage === "confirmer" ? (
        <td className={`${styles.number} ${balanceClass}`} data-label="Confirmer reported sent to cashiers">{outgoingDisplay}</td>
      ) : (
        <td className={styles.number} data-label="Cashier reported spent">
          {editing ? (
            <>
              <label className="sr-only" htmlFor={`${id}-spent`}>Cashier reported spent ({symbol})</label>
              <AmountInput id={`${id}-spent`} name="spent" form={id} min="0" defaultValue={spentRaw ?? undefined} className={styles.editInput} placeholder="0" />
            </>
          ) : spentDisplay}
        </td>
      )}
      <td className={styles.number} data-label="Expected closing">{expectedDisplay}</td>
      <td className={`${styles.number} ${editing ? "" : balanceClass}`} data-label={stage === "confirmer" ? "Confirmer reported closing balance" : "Cashier reported closing balance"}>
        {editing ? (
          <>
            <label className="sr-only" htmlFor={`${id}-remaining`}>{stage === "confirmer" ? "Confirmer reported closing balance" : "Cashier reported closing balance"} ({symbol})</label>
            <AmountInput id={`${id}-remaining`} name="remaining" form={id} min="0" defaultValue={remainingRaw} className={styles.editInput} placeholder="0" />
          </>
        ) : remainingDisplay}
      </td>
      <td className={`${styles.number} ${balanceClass}`} data-label="Difference">
        {differenceDisplay}
        {hasBalanceDifference && accepted && <small className={styles.acceptedTag}>Accepted</small>}
      </td>
      <td className={styles.actionCell}>
        {editable && (editing ? (
          <span className={styles.editActions}>
            <button type="button" className={styles.saveAction} disabled={busy} aria-busy={saving} onClick={save}>{saving && <span className="button-spinner" aria-hidden="true" />}{saving ? "Saving…" : "Save"}</button>
            {hasBalanceDifference && !accepted && (
              <button type="button" className={styles.acceptAction} disabled={busy} aria-busy={accepting} onClick={acceptDifference}>{accepting && <span className="button-spinner" aria-hidden="true" />}{accepting ? "Accepting…" : "Accept difference"}</button>
            )}
            <button type="button" className={styles.strikeAction} disabled={busy} aria-busy={striking} onClick={toggleStrikethrough}>{striking && <span className="button-spinner" aria-hidden="true" />}{striking ? (struck ? "Restoring…" : "Striking…") : (struck ? "Remove strikethrough" : "Strikethrough")}</button>
            <button type="button" className={styles.cancelAction} disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
          </span>
        ) : (
          <button type="button" className={styles.editAction} onClick={openEditor}>Edit</button>
        ))}
      </td>
    </>
  );
}
