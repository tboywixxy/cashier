"use client";

import { useId, useState } from "react";
import { openDeviceShift } from "@/app/actions";
import { ConfirmForm } from "@/components/confirm-form";
import { AmountInput } from "@/components/amount-input";
import { SubmitButton } from "@/components/submit-button";
import { formatAmount } from "@/lib/amount-format";

type BalanceType = { id: string; name: string };
type PreviousBalance = { balance_type_id: string; previous_closing: string | null };

function OpeningLine({ type, previous }: { type: BalanceType; previous?: string | null }) {
  const [amount, setAmount] = useState("");
  const [sameAsPrevious, setSameAsPrevious] = useState(false);
  const amountId = useId();
  const sameId = useId();
  const hasPrevious = previous != null;
  return <div className="shift-opening-line">
    <input type="hidden" name="type_id" value={type.id} />
    <label htmlFor={`${amountId}-reason`}>Opening difference explanation (optional)</label>
    <input id={`${amountId}-reason`} name="line_reason" maxLength={500} placeholder="Explain any difference from the previous shift closing balance" />
    {hasPrevious && <p className="tiny">Previous shift closing balance: <strong>{formatAmount(previous)}</strong></p>}
    {hasPrevious ? <label className="shift-opening-match" htmlFor={sameId}>
      <input id={sameId} type="checkbox" role="switch" checked={sameAsPrevious} onChange={(event) => setSameAsPrevious(event.target.checked)} />
      <span>Use previous shift closing balance</span>
    </label> : null}
    <div className="field">
      <label htmlFor={amountId}>{type.name} opening balance on device</label>
      <AmountInput id={amountId} name="line_amount" min="0" placeholder="0" required readOnly={sameAsPrevious} value={sameAsPrevious ? previous ?? "" : amount} onValueChange={setAmount} />
    </div>
  </div>;
}

export function DeviceShiftOpening({ shiftId, types, previous, returnTo }: { shiftId: string; types: BalanceType[]; previous: PreviousBalance[]; returnTo: string }) {
  return <ConfirmForm action={openDeviceShift} message="Submit these opening balances?" className="guided-form">
    <input type="hidden" name="shift_id" value={shiftId} />
    <input type="hidden" name="return_to" value={returnTo} />
    <p className="tiny">Enter the starting balance shown for each type.</p>
    {types.map((type) => <OpeningLine key={type.id} type={type} previous={previous.find((entry) => entry.balance_type_id === type.id)?.previous_closing} />)}
    <SubmitButton pendingLabel="Saving opening balances…" disabled={!types.length}>Save opening balances</SubmitButton>
  </ConfirmForm>;
}
