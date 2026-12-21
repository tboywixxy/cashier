import { Card, Empty } from "@/components/ui";
import { formatBalanceAmount } from "@/lib/amount-format";
import { cents } from "@/lib/money.mjs";

export type ReportedShiftBalance = {
  actor_id: string; device_id: string | null; period: string; balance_type_id: string;
  opening_amount: string | null; closing_amount: string | null;
};

export function AdminShiftBalances({ rows, people, types, deviceId, period, bossSent, cashierSent }: {
  rows: ReportedShiftBalance[];
  people: { id: string; full_name: string; role: string }[];
  types: { id: string; name: string }[];
  deviceId?: string;
  period: string;
  bossSent?: { confirmer_id: string; period: string; balance_type_id: string; boss_sent: string }[];
  cashierSent?: { confirmer_id: string; period: string; balance_type_id: string; amount: string }[];
}) {
  const role = deviceId ? "cashier" : "confirmer";
  const visible = rows.filter(row => (deviceId ? row.device_id === deviceId : row.device_id === null)
    && (period === "all" || row.period === period)
    && people.some(person => person.id === row.actor_id && person.role === role));
  const name = (id: string) => people.find(person => person.id === id)?.full_name ?? "Team member";
  const type = (id: string) => types.find(item => item.id === id)?.name ?? "Money type";
  const amount = (value: string | null, typeName: string) => value === null ? "Not entered" : formatBalanceAmount(value, typeName);
  const formatCents = (value: bigint, typeName: string) => {
    const absolute = value < BigInt(0) ? -value : value;
    const raw = `${value < BigInt(0) ? "-" : ""}${absolute / BigInt(100)}.${(absolute % BigInt(100)).toString().padStart(2, "0")}`;
    return formatBalanceAmount(raw, typeName);
  };
  return <Card title="Reported opening and closing balances" description={deviceId ? "Amounts entered by cashiers for this device and shift." : "Confirmer balances are compared with boss notes and amounts sent to cashiers."} className="span12">
    {visible.length ? <div className="tablewrap"><table className="table"><thead><tr><th>{deviceId ? "Cashier" : "Confirmer"}</th><th>Shift</th><th>Money type</th><th>Opening balance</th><th>Closing balance</th>{!deviceId && <><th>Expected closing</th><th>Difference</th></>}</tr></thead><tbody>{visible.map(row => {
      const typeName = type(row.balance_type_id);
      const boss = (bossSent ?? []).filter(item => item.confirmer_id === row.actor_id && item.period === row.period && item.balance_type_id === row.balance_type_id).reduce((sum, item) => sum + cents(item.boss_sent), BigInt(0));
      const sent = (cashierSent ?? []).filter(item => item.confirmer_id === row.actor_id && item.period === row.period && item.balance_type_id === row.balance_type_id).reduce((sum, item) => sum + cents(item.amount), BigInt(0));
      const expected = row.opening_amount === null ? null : cents(row.opening_amount) + boss - sent;
      const difference = expected === null || row.closing_amount === null ? null : cents(row.closing_amount) - expected;
      return <tr key={`${row.actor_id}:${row.device_id}:${row.period}:${row.balance_type_id}`}><td>{name(row.actor_id)}</td><td>{row.period === "morning" ? "Morning" : "Night"}</td><td>{typeName}</td><td>{amount(row.opening_amount, typeName)}</td><td>{amount(row.closing_amount, typeName)}</td>{!deviceId && <><td>{expected === null ? "—" : formatCents(expected, typeName)}</td><td className={difference === null ? undefined : difference === BigInt(0) ? "balance-match" : "balance-mismatch"}>{difference === null ? "—" : formatCents(difference, typeName)}</td></>}</tr>;
    })}</tbody></table></div> : <Empty text="No opening or closing balances have been reported for this shift." />}
  </Card>;
}
