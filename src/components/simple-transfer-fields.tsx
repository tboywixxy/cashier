"use client";

import { useId, useState } from "react";
import { AmountInput } from "@/components/amount-input";
import { CustomSelect } from "@/components/custom-select";
import { balanceCurrencySymbol } from "@/lib/amount-format";

type BalanceType = { id: string; name: string };

export function SimpleTransferFields({ types, amountLabel = "Amount sent" }: { types: BalanceType[]; amountLabel?: string }) {
  const [typeId, setTypeId] = useState("");
  const selected = types.find((type) => type.id === typeId);
  const symbol = balanceCurrencySymbol(selected?.name);
  const id = useId();
  function field(name: string, label: string, min: string) {
    return <div className="field"><label htmlFor={`${id}-${name}`}>{label}</label><div className="simple-amount-input">{symbol && <span aria-hidden="true">{symbol}</span>}<AmountInput id={`${id}-${name}`} name={name} min={min} required placeholder="0" /></div></div>;
  }
  return <>
    <CustomSelect label="Money type" name="balance_type_id" options={types.map((type) => ({ value: type.id, label: type.name }))} onValueChange={setTypeId} />
    {field("amount", amountLabel, "0.01")}
  </>;
}
