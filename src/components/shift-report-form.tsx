"use client";

import { useId, useState } from "react";
import { submitDeviceShift } from "@/app/actions";
import { ConfirmForm } from "@/components/confirm-form";
import { AmountInput } from "@/components/amount-input";
import { SubmitButton } from "@/components/submit-button";
import { Field } from "@/components/ui";
import { calculatedClosing, formatSignedCents } from "@/lib/reconciliation.mjs";

export type BalanceLine = { id: string; name: string; opening: string; transferred: string };

function ReportEntry({ line, amount, onAmountChange }: { line: BalanceLine; amount: string; onAmountChange: (value: string) => void }) {
  const id = useId();
  return <div className="shift-entry">
    <input type="hidden" name="type_id" value={line.id} />
    <label htmlFor={id}>{line.name.toUpperCase()} amount deducted</label>
    <AmountInput id={id} name="reported_amount" min="0" required placeholder="0" value={amount} onValueChange={onAmountChange} />
  </div>;
}

function ClosingEntry({ line, reported }: { line: BalanceLine; reported: string }) {
  const id = useId();
  const toggleId = useId();
  const [manualAmount, setManualAmount] = useState("");
  const [useCalculated, setUseCalculated] = useState(false);
  let calculated: bigint | null = null;
  if (reported && !reported.endsWith(".")) {
    try { calculated = calculatedClosing(line.opening, [line.transferred], [reported]); }
    catch { /* Incomplete amount; wait for a valid reported entry. */ }
  }
  const canUseCalculated = calculated !== null && calculated >= BigInt(0);
  const calculatedAmount = calculated !== null && calculated >= BigInt(0) ? formatSignedCents(calculated).replaceAll(",", "") : "";
  return <div className="shift-entry">
    <p className="shift-calculation">
      {calculated === null ? "Enter the amount deducted to calculate the closing balance." : <>
        <span>Calculated closing · Opening {formatSignedCents(calculatedClosing(line.opening, [], []))} + confirmed received {formatSignedCents(calculatedClosing("0", [line.transferred], []))} − amount deducted {formatSignedCents(calculatedClosing("0", [reported], []))}</span>
        <strong>{formatSignedCents(calculated)}</strong>
      </>}
    </p>
    {calculated !== null && calculated < BigInt(0) && <p className="shift-calculation-warning">Amount deducted exceeds opening plus confirmed transfers. Check these figures.</p>}
    <label className="shift-opening-match" htmlFor={toggleId}>
      <input id={toggleId} type="checkbox" role="switch" checked={useCalculated && canUseCalculated} disabled={!canUseCalculated} onChange={(event) => setUseCalculated(event.target.checked)} />
      <span>Use calculated closing balance</span>
    </label>
    <label htmlFor={id}>{line.name} actual closing balance</label>
    <AmountInput id={id} name="closing_amount" min="0" required placeholder="0" readOnly={useCalculated && canUseCalculated} value={useCalculated && canUseCalculated ? calculatedAmount : manualAmount} onValueChange={setManualAmount} />
  </div>;
}

export function ShiftReportForm({ shiftId, lines, returnTo, hasUnresolvedTransfers = false }: { shiftId: string; lines: BalanceLine[]; returnTo: string; hasUnresolvedTransfers?: boolean }) {
  const [reported, setReported] = useState<Record<string, string>>({});
  return <ConfirmForm action={submitDeviceShift} message="Submit this shift's report and closing balances for admin review?" className="cashier-close-form">
    <input type="hidden" name="shift_id" value={shiftId} />
    <input type="hidden" name="return_to" value={returnTo} />
    <div><h2>Close shift</h2><p className="tiny">Enter the amount deducted for each type; the calculation subtracts this amount from opening plus confirmed transfers received. Use the calculated balance when it matches the device, or enter the device balance yourself.</p></div>
    <section className="cashier-close-section" aria-label="Amounts deducted">
      <h3>Amounts deducted</h3>
      <div className="shift-entry-grid">{lines.map((line) => <ReportEntry key={line.id} line={line} amount={reported[line.id] ?? ""} onAmountChange={(amount) => setReported((current) => ({ ...current, [line.id]: amount }))} />)}</div>
    </section>
    <section className="cashier-close-section" aria-label="Closing balances">
      <h3>Actual closing balances</h3>
      <div className="shift-entry-grid">{lines.map((line) => <ClosingEntry key={line.id} line={line} reported={reported[line.id] ?? ""} />)}</div>
    </section>
    <Field label="Submission note or discrepancy explanation (optional)" name="notes" placeholder="Explain any differences for the admin reviewer" />
    {hasUnresolvedTransfers && <p className="form-warning">Confirm or resolve all transfers for this shift before submitting its closing balance.</p>}
    <SubmitButton pendingLabel="Submitting closing…" disabled={!lines.length || hasUnresolvedTransfers}>Submit closing for review</SubmitButton>
  </ConfirmForm>;
}
