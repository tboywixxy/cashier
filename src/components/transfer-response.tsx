import { answerTransfer } from "@/app/actions";
import { SubmitButton } from "@/components/submit-button";
import { formatAmount } from "@/lib/amount-format";

export function TransferResponse({ id, kind, amount, typeName, sender, returnTo }: { id: string; kind: "funding" | "allocation"; amount: string; typeName: string; sender: string; returnTo: string }) {
  return <div className="stack">
    <form action={answerTransfer} className="guided-form">
      <input type="hidden" name="transfer_id" value={id} /><input type="hidden" name="kind" value={kind} /><input type="hidden" name="status" value="confirmed" /><input type="hidden" name="displayed_amount" value={amount} /><input type="hidden" name="return_to" value={returnTo} />
      <label className="transfer-confirm-label"><input type="checkbox" name="confirm_receipt" value="yes" required /> <span>I confirm I received <strong>{typeName} {formatAmount(amount)}</strong> from {sender}.</span></label>
      <SubmitButton className="btn small" pendingLabel="Confirming…">Confirm receipt</SubmitButton>
    </form>
    <details><summary>Report a problem</summary><form action={answerTransfer} className="guided-form">
      <input type="hidden" name="transfer_id" value={id} /><input type="hidden" name="kind" value={kind} /><input type="hidden" name="status" value="disputed" /><input type="hidden" name="displayed_amount" value={amount} /><input type="hidden" name="return_to" value={returnTo} />
      <label>What is wrong? <textarea name="reason" required maxLength={500} /></label><SubmitButton className="btn secondary small" pendingLabel="Reporting…">Report problem</SubmitButton>
    </form></details>
  </div>;
}
