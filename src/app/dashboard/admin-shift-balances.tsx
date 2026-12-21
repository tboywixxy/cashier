import { Card, Empty } from "@/components/ui";
import { formatBalanceAmount } from "@/lib/amount-format";
import { cents } from "@/lib/money.mjs";

export type ReportedShiftBalance = {
  actor_id: string; device_id: string | null; period: string; balance_type_id: string;
  opening_amount: string | null; closing_amount: string | null;
};

type CashierSentRow = {
  confirmer_id: string; cashier_id?: string; period: string; device_id?: string | null; balance_type_id: string; amount: string;
};

type CashierReportRow = {
  actor_id: string; shift_id: string | null; period: string; balance_type_id: string; received: string; spent: string | null; remaining: string;
};

type ShiftRow = {
  id: string; device_id: string; cashier_id: string; period: string;
};

export function AdminShiftBalances({ rows, people, types, deviceId, period, bossSent, cashierSent, cashierReports, shifts }: {
  rows: ReportedShiftBalance[];
  people: { id: string; full_name: string; role: string }[];
  types: { id: string; name: string }[];
  deviceId?: string;
  period: string;
  bossSent?: { confirmer_id: string; period: string; balance_type_id: string; boss_sent: string }[];
  cashierSent?: CashierSentRow[];
  cashierReports?: CashierReportRow[];
  shifts?: ShiftRow[];
}) {
  const role = deviceId ? "cashier" : "confirmer";
  const visible = rows.filter(row => (deviceId ? row.device_id === deviceId : row.device_id === null)
    && (period === "all" || row.period === period)
    && people.some(person => person.id === row.actor_id && person.role === role));
  const name = (id: string) => people.find(person => person.id === id)?.full_name ?? "Team member";
  const type = (id: string) => types.find(item => item.id === id)?.name ?? "Money type";
  const amount = (value: string | number | null, typeName: string) => value === null ? "Not entered" : formatCents(cents(value), typeName);
  const formatCents = (value: bigint, typeName: string) => {
    const absolute = value < BigInt(0) ? -value : value;
    const raw = `${value < BigInt(0) ? "-" : ""}${absolute / BigInt(100)}.${(absolute % BigInt(100)).toString().padStart(2, "0")}`;
    return formatBalanceAmount(raw, typeName);
  };
  return <Card
    title="Reported opening and closing balances"
    description={deviceId
      ? "Cashier closing balance is checked against Opening + Confirmer sent − Money spent and must match Money left after shift."
      : "Confirmer balances are compared with boss notes and amounts sent to cashiers."}
    className="span12"
  >
    {visible.length ? <div className="tablewrap"><table className="table"><thead><tr>
      <th>{deviceId ? "Cashier" : "Confirmer"}</th>
      <th>Shift</th>
      <th>Money type</th>
      <th>Opening balance</th>
      <th>Closing balance</th>
      {deviceId && <th>Money left (report)</th>}
      <th>Expected closing</th>
      {!deviceId && <th>Difference</th>}
    </tr></thead><tbody>{visible.map(row => {
      const typeName = type(row.balance_type_id);
      if (deviceId) {
        const shiftRow = (shifts ?? []).find(item => item.device_id === deviceId && item.cashier_id === row.actor_id && item.period === row.period);
        const report = shiftRow
          ? (cashierReports ?? []).find(item => item.shift_id === shiftRow.id && item.balance_type_id === row.balance_type_id)
          : undefined;
        const confirmerSent = (cashierSent ?? [])
          .filter(item => item.cashier_id === row.actor_id && item.period === row.period && item.device_id === deviceId && item.balance_type_id === row.balance_type_id)
          .reduce((sum, item) => sum + cents(item.amount), BigInt(0));
        const expected = row.opening_amount !== null && report?.spent != null
          ? cents(row.opening_amount) + confirmerSent - cents(report.spent)
          : null;
        const difference = expected !== null && row.closing_amount !== null
          ? cents(row.closing_amount) - expected
          : null;
        const closingMatchesLeft = row.closing_amount !== null && report?.remaining != null
          ? cents(row.closing_amount) === cents(report.remaining)
          : null;
        const hasDiff = (difference !== null && difference !== BigInt(0)) || closingMatchesLeft === false;
        const isMatched = !hasDiff && (difference === BigInt(0) || closingMatchesLeft === true);
        const closingClass = hasDiff ? "balance-mismatch" : isMatched ? "balance-match" : undefined;
        const leftClass = closingMatchesLeft === null ? undefined : closingMatchesLeft ? "balance-match" : "balance-mismatch";
        return <tr key={`${row.actor_id}:${row.device_id}:${row.period}:${row.balance_type_id}`}>
          <td>{name(row.actor_id)}</td>
          <td>{row.period === "morning" ? "Morning" : "Night"}</td>
          <td>{typeName}</td>
          <td>{amount(row.opening_amount, typeName)}</td>
          <td className={closingClass}>{amount(row.closing_amount, typeName)}</td>
          <td className={leftClass}>{report ? formatCents(cents(report.remaining), typeName) : "—"}</td>
          <td>{expected === null ? "—" : formatCents(expected, typeName)}</td>
        </tr>;
      }
      const boss = (bossSent ?? []).filter(item => item.confirmer_id === row.actor_id && item.period === row.period && item.balance_type_id === row.balance_type_id).reduce((sum, item) => sum + cents(item.boss_sent), BigInt(0));
      const sent = (cashierSent ?? []).filter(item => item.confirmer_id === row.actor_id && item.period === row.period && item.balance_type_id === row.balance_type_id).reduce((sum, item) => sum + cents(item.amount), BigInt(0));
      const expected = row.opening_amount === null ? null : cents(row.opening_amount) + boss - sent;
      const difference = expected === null || row.closing_amount === null ? null : cents(row.closing_amount) - expected;
      return <tr key={`${row.actor_id}:${row.device_id}:${row.period}:${row.balance_type_id}`}><td>{name(row.actor_id)}</td><td>{row.period === "morning" ? "Morning" : "Night"}</td><td>{typeName}</td><td>{amount(row.opening_amount, typeName)}</td><td>{amount(row.closing_amount, typeName)}</td><td>{expected === null ? "—" : formatCents(expected, typeName)}</td><td className={difference === null ? undefined : difference === BigInt(0) ? "balance-match" : "balance-mismatch"}>{difference === null ? "—" : formatCents(difference, typeName)}</td></tr>;
    })}</tbody></table></div> : <Empty text="No opening or closing balances have been reported for this shift." />}
  </Card>;
}
