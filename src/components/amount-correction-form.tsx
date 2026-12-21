"use client";

import { useState } from "react";
import { correctAmount, resolveAllocationProblem } from "@/app/actions";
import { AmountInput } from "@/components/amount-input";
import { SubmitButton } from "@/components/submit-button";
import { cents } from "@/lib/money.mjs";
import { amountInputValue, formatAmount } from "@/lib/amount-format";

export function AmountCorrectionForm({ kind, id, current, max, available, returnTo, responseId }: {
  kind: string;
  id: string;
  current: string;
  max?: string | null;
  available?: string | null;
  returnTo?: string;
  responseId?: string;
}) {
  const [next, setNext] = useState(() => amountInputValue(current));
  let changed = false;
  try { changed = cents(next) !== cents(current) && cents(next) > BigInt(0); }
  catch { /* Wait for a complete amount. */ }

  return <form action={responseId ? resolveAllocationProblem : correctAmount} className="stack" style={{ minWidth: 190, marginTop: 8 }}>
    <input type="hidden" name="target_kind" value={kind} />
    <input type="hidden" name="target_id" value={id} />
    {responseId && <input type="hidden" name="response_id" value={responseId} />}
    {returnTo && <input type="hidden" name="return_to" value={returnTo} />}
    <AmountInput name="corrected_amount" aria-label="Corrected amount" placeholder="Corrected amount" value={next} onValueChange={setNext} min={kind === "allocation" ? "0.01" : undefined} max={max ?? undefined} required />
    {max && available != null && <small className="tiny">Maximum corrected amount: {formatAmount(max)} (available {formatAmount(available)} + sent {formatAmount(current)}).</small>}
    {responseId ? <small className="tiny">Keep the amount if the problem was delivery or network related. Explain what happened so the cashier can check again.</small> : !changed && <small className="tiny">Enter a different amount to save a correction.</small>}
    <input name="reason" aria-label={responseId ? "Resolution reason" : "Correction reason"} placeholder={responseId ? "Explain how the problem was resolved" : "Reason (5+ characters)"} minLength={responseId ? undefined : 5} maxLength={500} required />
    <SubmitButton className="btn small" pendingLabel={responseId ? "Saving resolution…" : "Saving correction…"} disabled={!responseId && !changed}>{responseId ? changed ? "Save correction and resolution" : "Save resolution" : "Save correction"}</SubmitButton>
  </form>;
}
