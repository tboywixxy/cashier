"use client";

import { useActionState, useId } from "react";
import { AmountInput } from "@/components/amount-input";
import { SubmitButton } from "@/components/submit-button";
import { shiftDisplayLabel } from "@/lib/format";
import { balanceCurrencySymbol } from "@/lib/amount-format";
import { saveAdminVodaSent, type VodaSaveState } from "./admin-voda-actions";
import styles from "./reconciliation.module.css";

export function AdminVodaForm({ day, period, deviceId, deviceName, typeId, typeName, total, enabled }: {
  day: string;
  period: "morning" | "night";
  deviceId: string;
  deviceName: string;
  typeId: string;
  typeName: string;
  total: string;
  enabled: boolean;
}) {
  const [state, action] = useActionState(saveAdminVodaSent, {} as VodaSaveState);
  const id = useId();
  return <section className={`span12 ${styles.vodaPanel}`} aria-label={`${typeName} sent`}>
    <h2>{typeName} sent</h2>
    <p>{deviceName} · {day} · {shiftDisplayLabel(period, true)}</p>
    <form action={action} className={styles.vodaForm} data-managed-submit>
      <input type="hidden" name="device_id" value={deviceId} />
      <input type="hidden" name="business_date" value={day} />
      <input type="hidden" name="period" value={period} />
      <input type="hidden" name="balance_type_id" value={typeId} />
      <input type="hidden" name="expected_amount" value={total} />
      <div className={styles.vodaAmountField}>
        <label htmlFor={id}>Total {typeName} sent ({balanceCurrencySymbol(typeName)})</label>
        <AmountInput key={total} id={id} name="amount" defaultValue={total} min="0" required disabled={!enabled} />
      </div>
      <SubmitButton pendingLabel="Saving…" disabled={!enabled}>Save</SubmitButton>
    </form>
    {state.error && <p className="banner error" role="alert">{state.error}</p>}
    {state.success && <p className="banner success" role="status">{state.success}</p>}
  </section>;
}
