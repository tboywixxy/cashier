"use client";

import { useRef, useState } from "react";
import { setFundingTotalsBatch } from "@/app/actions";
import { AmountInput } from "@/components/amount-input";
import { CustomSelect } from "@/components/custom-select";
import { SubmitButton } from "@/components/submit-button";
import { shiftDisplayLabel } from "@/lib/format";

type Confirmer = { id: string; full_name: string };
type MoneyType = { id: string; name: string };
type FundingRow = {
  key: number;
  originalId: string;
  selectedId: string;
  newName: boolean;
  amounts: Record<string, string>;
};

export function FundingTotalsForm({
  confirmers,
  types,
  savedRows,
  day,
  period,
  returnTo,
  enabled,
}: {
  confirmers: Confirmer[];
  types: MoneyType[];
  savedRows: { confirmerId: string; amounts: Record<string, string> }[];
  day: string;
  period: "morning" | "night";
  returnTo: string;
  enabled: boolean;
}) {
  const [rows, setRows] = useState<FundingRow[]>(() => savedRows.length
    ? savedRows.map((row, key) => ({ key, originalId: row.confirmerId, selectedId: row.confirmerId, newName: false, amounts: row.amounts }))
    : [{ key: 0, originalId: "", selectedId: "", newName: false, amounts: {} }]);
  const nextKey = useRef(rows.length);

  function updateRow(key: number, changes: Partial<FundingRow>) {
    setRows((current) => current.map((row) => row.key === key ? { ...row, ...changes } : row));
  }

  return (
    <form action={setFundingTotalsBatch} className="funding-table-form" data-managed-submit>
      <input type="hidden" name="return_to" value={returnTo} />
      <input type="hidden" name="business_date" value={day} />
      <input type="hidden" name="period" value={period} />
      <p className="funding-shift-context">
        <strong>Entering amounts for {shiftDisplayLabel(period, true)} · {day}</strong>
        <span>Choose who received money and edit the total sent to each confirmer.</span>
      </p>
      <div className="tablewrap"><table className="table">
        <thead><tr><th scope="col">Confirmer</th>{types.map((type) => <th scope="col" key={type.id}>{type.name}</th>)}</tr></thead>
        <tbody>{rows.map((row) => (
          <tr key={row.key}>
            <th scope="row">
              <input type="hidden" name="row_id" value={row.key} />
              <input type="hidden" name={`original:${row.key}`} value={row.originalId} />
              {row.newName ? (
                <>
                  <label className="sr-only" htmlFor={`new-confirmer-${row.key}`}>New confirmer name</label>
                  <input id={`new-confirmer-${row.key}`} name={`new_name:${row.key}`} type="text" maxLength={120} placeholder="Enter full name" required />
                </>
              ) : (
                <CustomSelect
                  label="Confirmer"
                  name={`confirmer:${row.key}`}
                  defaultValue={row.selectedId}
                  options={confirmers.map((person) => ({ value: person.id, label: person.full_name }))}
                  onValueChange={(selectedId) => updateRow(row.key, { selectedId })}
                />
              )}
              <button type="button" className="textbtn funding-name-switch" onClick={() => updateRow(row.key, { newName: !row.newName, selectedId: "" })}>{row.newName ? "Choose saved name" : "New name"}</button>
              {!row.originalId && rows.length > 1 && <button type="button" className="textbtn funding-name-switch" onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}>Remove row</button>}
            </th>
            {types.map((type) => <td key={type.id}>
              <label className="sr-only" htmlFor={`funding-${row.key}-${type.id}`}>{type.name} total amount sent</label>
              <AmountInput id={`funding-${row.key}-${type.id}`} name={`amount:${row.key}:${type.id}`} min="0" defaultValue={row.amounts[type.id] ?? "0"} placeholder="0" />
            </td>)}
          </tr>
        ))}</tbody>
      </table></div>
      <button type="button" className="textbtn funding-add-confirmer" onClick={() => {
        const key = nextKey.current++;
        setRows((current) => [...current, { key, originalId: "", selectedId: "", newName: false, amounts: {} }]);
      }}>+ Add another confirmer</button>
      <SubmitButton pendingLabel="Saving…" disabled={!enabled}>Save amounts</SubmitButton>
    </form>
  );
}
