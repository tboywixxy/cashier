"use client";

import { useId, useRef } from "react";
import { saveReportedShiftBalances } from "@/app/actions";
import { SubmitButton } from "@/components/submit-button";
import { AmountInput } from "@/components/amount-input";

type Type = { id: string; name: string };
type Balance = { balance_type_id: string; opening_amount: string | number | null; closing_amount: string | number | null };
const asText = (value: string | number | null | undefined) => value === null || value === undefined ? "" : String(value);

export function ShiftBalanceEditor({ day, period, deviceId, types, balances, returnTo }: {
  day: string; period: string; deviceId?: string; types: Type[]; balances: Balance[]; returnTo: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const openingCount = balances.filter(row => types.some(type => type.id === row.balance_type_id) && row.opening_amount !== null).length;
  const closingCount = balances.filter(row => types.some(type => type.id === row.balance_type_id) && row.closing_amount !== null).length;
  return <>
    <div className="shift-balance-actions">
      <button type="button" onClick={() => dialog.current?.showModal()} aria-haspopup="dialog"><strong>Opening balance</strong><span>{openingCount} of {types.length} entered · Edit</span></button>
      <button type="button" onClick={() => dialog.current?.showModal()} aria-haspopup="dialog"><strong>Closing balance</strong><span>{closingCount} of {types.length} entered · Edit</span></button>
    </div>
    <dialog ref={dialog} className="confirm-dialog shift-balance-dialog" aria-labelledby={titleId}>
      <div className="account-deletion-dialog-header"><div><h2 id={titleId}>Opening and closing balances</h2><p>{period === "morning" ? "Morning" : "Night"} · {day}</p></div><button type="button" className="report-drawer-close" aria-label="Close balances popup" onClick={() => dialog.current?.close()}>×</button></div>
      <form action={saveReportedShiftBalances} className="stack">
        <input type="hidden" name="business_date" value={day} /><input type="hidden" name="period" value={period} /><input type="hidden" name="return_to" value={returnTo} />
        {deviceId && <input type="hidden" name="device_id" value={deviceId} />}
        <p className="tiny">Enter your overall balance at the start and end of this shift for each money type. These are separate from the money received and left in the transfer report. Leave a field blank if it has not been reported.</p>
        <div className="tablewrap"><table className="table"><thead><tr><th>Money type</th><th>Opening balance</th><th>Closing balance</th></tr></thead><tbody>{types.map(type => {
          const balance = balances.find(row => row.balance_type_id === type.id);
          return <tr key={type.id}><th scope="row">{type.name}<input type="hidden" name="balance_type_id" value={type.id} /></th><td><label className="sr-only" htmlFor={`opening-${type.id}`}>{type.name} opening balance</label><AmountInput id={`opening-${type.id}`} name={`opening_${type.id}`} min="0" defaultValue={asText(balance?.opening_amount)} placeholder="0" /></td><td><label className="sr-only" htmlFor={`closing-${type.id}`}>{type.name} closing balance</label><AmountInput id={`closing-${type.id}`} name={`closing_${type.id}`} min="0" defaultValue={asText(balance?.closing_amount)} placeholder="0" /></td></tr>;
        })}</tbody></table></div>
        <div className="confirm-dialog-actions"><button type="button" className="btn secondary" onClick={() => dialog.current?.close()}>Cancel</button><SubmitButton pendingLabel="Saving…" disabled={!types.length}>Save balances</SubmitButton></div>
      </form>
    </dialog>
  </>;
}
