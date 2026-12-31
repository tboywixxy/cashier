"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { AmountInput } from "@/components/amount-input";
import { amountInputValue, formatBalanceAmount } from "@/lib/amount-format";
import type { RemittanceSlot } from "@/lib/boss-remittances";
import { adminSaveBossRemittance } from "./boss-remittance-actions";
import styles from "./reconciliation.module.css";

export function BossRemittanceRow({
  mode,
  day,
  slot,
  slotDisplay,
  seat,
  staffName,
  amountRaw,
  submittedDisplay,
  returnTo,
  editable,
}: {
  mode: "telecel" | "customer-care";
  day: string;
  slot: RemittanceSlot;
  slotDisplay: string;
  seat: 1 | 2;
  staffName?: string;
  amountRaw?: string;
  submittedDisplay?: string;
  returnTo: string;
  editable: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, startTransition] = useTransition();
  const formId = useId();
  const channel = mode === "telecel" ? "telecel" : "mtn";
  const staffLabel = mode === "telecel" ? "Confirmer name" : `Customer Care ${seat} name`;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      await adminSaveBossRemittance(formData);
      setEditing(false);
    });
  }

  if (!editing) {
    return (
      <tr>
        <td><strong>{slotDisplay}</strong></td>
        <td>{staffName ? staffName : <span className="muted">Pending</span>}</td>
        <td>
          {amountRaw != null ? (
            <strong>{formatBalanceAmount(amountRaw, channel)}</strong>
          ) : (
            <span className="muted">—</span>
          )}
        </td>
        <td>{submittedDisplay ? submittedDisplay : <span className="muted">—</span>}</td>
        <td className={styles.actionCell}>
          {editable && (
            <button
              type="button"
              className="btn secondary"
              onClick={() => setEditing(true)}
            >
              {staffName ? "Edit" : "Add"}
            </button>
          )}
        </td>
      </tr>
    );
  }

  return (
    <tr>
      <td>
        <strong>{slotDisplay}</strong>
        <form id={formId} onSubmit={handleSubmit}>
          <input type="hidden" name="mode" value={mode} />
          <input type="hidden" name="business_date" value={day} />
          <input type="hidden" name="report_slot" value={slot} />
          <input type="hidden" name="slot_seat" value={String(seat)} />
          <input type="hidden" name="return_to" value={returnTo} />
        </form>
      </td>
      <td>
        <label className="sr-only" htmlFor={`${formId}-name`}>{staffLabel}</label>
        <input
          id={`${formId}-name`}
          form={formId}
          name="staff_name"
          type="text"
          required
          maxLength={120}
          defaultValue={staffName ?? ""}
          placeholder={staffLabel}
          disabled={saving}
        />
      </td>
      <td>
        <label className="sr-only" htmlFor={`${formId}-amount`}>
          {mode === "telecel" ? "Telecel sent (GH₵)" : "MTN sent (GH₵)"}
        </label>
        <AmountInput
          id={`${formId}-amount`}
          form={formId}
          name="amount"
          min="0"
          required
          defaultValue={amountRaw != null ? amountInputValue(amountRaw) : ""}
          placeholder="0"
          disabled={saving}
        />
      </td>
      <td>{submittedDisplay ? submittedDisplay : <span className="muted">—</span>}</td>
      <td className={styles.actionCell}>
        <div className={styles.rowActions}>
          <button type="submit" form={formId} className="btn" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            className="btn secondary"
            disabled={saving}
            onClick={() => setEditing(false)}
          >
            Cancel
          </button>
        </div>
      </td>
    </tr>
  );
}
