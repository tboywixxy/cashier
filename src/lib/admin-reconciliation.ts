import { cents } from "./money.mjs";

export type MoneyType = { id: string; name: string; active: boolean; confirmer_enabled?: boolean };
export type Person = { id: string; full_name: string; role: string; active: boolean };
export type Transfer = {
  id: string; balance_type_id: string; amount: string; created_by: string;
  created_at: string; business_date: string; period?: string;
  confirmer_id?: string; cashier_id?: string | null; device_shift_id?: string | null;
  reference?: string | null; notes?: string | null;
};
export type Shift = { id: string; device_id: string; cashier_id: string | null; period: string; status: string };
export type MoneyReport = { actor_id: string | null; shift_id: string | null; period: string; balance_type_id: string; opening?: string | null; received: string; remaining: string; spent?: string | null; reported_at: string };
export type Wallet = { shift_id: string; balance_type_id: string; opening: string | null; received: string; last_wallet: string | null };
export type Comparison = {
  key: string; stage: "confirmer" | "cashier"; personId: string; period: string;
  typeId: string; shift?: Shift; sent: bigint; original: bigint;
  report?: MoneyReport; difference: bigint | null; expectedClosing: bigint | null; balanceDifference: bigint | null;
  transfers: Transfer[]; outgoing: Transfer[]; issues: string[];
  status: "difference" | "missing" | "review" | "matched";
};
export type ReconciliationInput = {
  fundings: Transfer[]; allocations: Transfer[]; shifts: Shift[]; reports: MoneyReport[];
  wallets: Wallet[]; corrections: Map<string, string>; excluded: Set<string>;
  adminSenderIds?: Set<string>;
};

export function decimal(value: bigint): string {
  const absolute = value < BigInt(0) ? -value : value;
  return `${value < BigInt(0) ? "-" : ""}${absolute / BigInt(100)}.${String(absolute % BigInt(100)).padStart(2, "0")}`;
}

/** Compare independent reports at their actual reporting scope, never once per sender. */
export function buildReconciliation(input: ReconciliationInput): Comparison[] {
  const { fundings, allocations, shifts, reports, wallets, corrections, excluded } = input;
  const shiftMap = new Map(shifts.map((shift) => [shift.id, shift]));
  const rows = new Map<string, Comparison>();
  function row(stage: Comparison["stage"], personId: string, period: string, typeId: string, shift?: Shift, orphanId?: string) {
    const key = JSON.stringify([stage, personId, period, typeId, shift?.id ?? orphanId ?? null]);
    let result = rows.get(key);
    if (!result) {
      result = { key, stage, personId, period, typeId, shift, sent: BigInt(0), original: BigInt(0), difference: null, expectedClosing: null, balanceDifference: null, transfers: [], outgoing: [], issues: [], status: "missing" };
      rows.set(key, result);
    }
    return result;
  }
  function addTransfer(target: Comparison, transfer: Transfer) {
    target.transfers.push(transfer);
    if (excluded.has(transfer.id)) {
      target.issues.push("Contains excluded records; report totals may still include them.");
    } else {
      target.original += cents(transfer.amount);
      target.sent += cents(corrections.get(transfer.id) ?? transfer.amount);
    }
  }
  for (const funding of fundings) {
    addTransfer(row("confirmer", funding.confirmer_id!, funding.period ?? "unknown", funding.balance_type_id), funding);
  }
  for (const allocation of allocations) {
    const shift = shiftMap.get(allocation.device_shift_id ?? "");
    const period = shift?.period ?? "unknown";
    if (!input.adminSenderIds?.has(allocation.created_by)) {
      const sender = row("confirmer", allocation.created_by, period, allocation.balance_type_id);
      sender.outgoing.push(allocation);
      if (excluded.has(allocation.id)) sender.issues.push("Outgoing records include an exclusion; review the reported balance.");
    }
    const recipientId = shift?.cashier_id ?? allocation.cashier_id ?? "unclaimed";
    const recipient = row("cashier", recipientId, period, allocation.balance_type_id, shift, allocation.device_shift_id ?? "unassigned");
    addTransfer(recipient, allocation);
    if (!shift || (allocation.cashier_id != null && shift.cashier_id !== allocation.cashier_id)) recipient.issues.push("Transfer has no matching cashier shift. Check the original record.");
  }
  for (const wallet of wallets) {
    const shift = shiftMap.get(wallet.shift_id);
    if (shift) row("cashier", shift.cashier_id ?? "unclaimed", shift.period, wallet.balance_type_id, shift);
    else row("cashier", "unknown", "unknown", wallet.balance_type_id, undefined, wallet.shift_id).issues.push("Shift details unavailable.");
  }
  for (const report of reports) {
    const shift = report.shift_id ? shiftMap.get(report.shift_id) : undefined;
    const reportPersonId = report.shift_id
      ? (shift?.cashier_id ?? report.actor_id ?? "unclaimed")
      : (report.actor_id ?? "unclaimed");
    const target = row(report.shift_id ? "cashier" : "confirmer", reportPersonId, report.period, report.balance_type_id, shift, report.shift_id ?? undefined);
    if (target.report) throw new Error("More than one latest report was returned for the same person, shift and money type.");
    target.report = report;
    if (report.shift_id && (!shift || (report.actor_id !== null && shift.cashier_id !== report.actor_id) || shift.period !== report.period)) target.issues.push("Report does not match its cashier shift.");
  }
  return [...rows.values()].map((item) => {
    if (item.period !== "morning" && item.period !== "night") item.issues.push("Shift is unknown; this record cannot be assigned to Morning or Night.");
    item.issues = [...new Set(item.issues)];
    item.difference = item.report ? cents(item.report.received) - item.sent : null;
    const outgoing = item.outgoing.filter((entry) => !excluded.has(entry.id))
      .reduce((total, entry) => total + cents(corrections.get(entry.id) ?? entry.amount), BigInt(0));
    if (item.stage === "confirmer" && item.report) {
      const opening = item.report.opening != null ? cents(item.report.opening) : BigInt(0);
      item.expectedClosing = opening + cents(item.report.received) - outgoing;
      item.balanceDifference = item.expectedClosing - cents(item.report.remaining);
    } else if (item.stage === "cashier" && item.report && item.report.opening != null && item.report.spent != null) {
      item.expectedClosing = cents(item.report.opening) + item.sent - cents(item.report.spent);
      item.balanceDifference = item.expectedClosing - cents(item.report.remaining);
    } else {
      item.expectedClosing = null;
      item.balanceDifference = null;
    }
    item.status = item.issues.length ? "review" : !item.report ? "missing" : item.difference !== BigInt(0) || item.balanceDifference !== null && item.balanceDifference !== BigInt(0) ? "difference" : "matched";
    return item;
  });
}

/** Do not cancel shortages against excesses or mix the two transfer stages. */
export function summarizeComparisons(rows: Comparison[]) {
  let short = BigInt(0); let excess = BigInt(0); let matched = 0; let missing = 0; let review = 0;
  for (const row of rows) {
    if (!row.report) missing++;
    if (row.status === "review") { review++; continue; }
    if (row.status === "matched") matched++;
    if (row.difference !== null && row.difference < BigInt(0)) short -= row.difference;
    if (row.difference !== null && row.difference > BigInt(0)) excess += row.difference;
  }
  return { short, excess, matched, missing, review };
}
