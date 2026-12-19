"use client";

import { useId, useState } from "react";
import { CustomSelect } from "@/components/custom-select";
import { AmountInput } from "@/components/amount-input";
import { formatAmount } from "@/lib/amount-format";

type Balance = { balance_type_id: string; available: string | null; on_date: string | null };

export function AllocationAmountFields({
  types,
  balances,
}: {
  types: { id: string; name: string }[];
  balances: Balance[];
}) {
  const [typeId, setTypeId] = useState("");
  const amountId = useId();
  const balanceId = useId();
  const selectedBalance = balances.find((balance) => balance.balance_type_id === typeId);
  const available = selectedBalance?.available ?? null;
  const canAllocate = available !== null && Number(available) > 0;

  return <>
    <CustomSelect
      label="Balance type"
      name="balance_type_id"
      options={types.map((type) => ({ value: type.id, label: type.name }))}
      onValueChange={(value) => {
        setTypeId(value);
      }}
    />
    <div className="field">
      <label htmlFor={amountId}>Amount</label>
      <small id={balanceId} className="tiny allocation-available" aria-live="polite">
        {typeId ? available === null ? "Set the initial balance for this type first." : `Available at selected date: ${formatAmount(selectedBalance?.on_date)}. Maximum safe to send: ${formatAmount(available)}` : "Choose a balance type to see its available balance."}
      </small>
      <AmountInput
        id={amountId}
        name="amount"
        min="0.01"
        max={available ?? undefined}
        required
        disabled={!canAllocate}
        placeholder="0.00"
        aria-describedby={balanceId}
      />
    </div>
  </>;
}
