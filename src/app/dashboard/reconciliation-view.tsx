
import { businessToday, shiftDisplayLabel } from "@/lib/format";
import { formatBalanceAmount } from "@/lib/amount-format";
import { cents } from "@/lib/money.mjs";
import { latestTransferCorrections } from "@/lib/latest-transfer-corrections";
import { buildReconciliation, decimal, type Comparison, type MoneyType, type Person, type Transfer, type Shift, type MoneyReport, type Wallet } from "@/lib/admin-reconciliation";
import type { Actor } from "@/lib/auth";
import type { createClient } from "@/lib/supabase/server";
import type { Company } from "./views";
import styles from "./reconciliation.module.css";

type Client = Awaited<ReturnType<typeof createClient>>;
type Page<T> = { data: T[] | null; error: { message: string } | null };
// Page every source: a busy day must never silently stop at the API row limit.
async function readAll<T>(read: (start: number, end: number) => PromiseLike<Page<T>>) {
  const rows: T[] = [];
  for (;;) {
    const result = await read(rows.length, rows.length + 499);
    if (result.error) throw result.error;
    rows.push(...(result.data ?? []));
    if (!result.data?.length) return rows;
  }
}
function validDay(value?: string) {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T12:00:00Z`)) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
}

export async function ReconciliationView({ supabase, actor, company, date, shift, stage, deviceId, showToolbar = true }: { supabase: Client; actor: Actor; company: Company; date?: string; shift?: string; stage?: Comparison["stage"]; deviceId?: string; showToolbar?: boolean }) {
  if (actor.role !== "company_admin" || !actor.company_id) throw new Error("Company administrator access required.");
  const day = validDay(date) ? date! : businessToday(company.timezone);
  const period = shift === "morning" || shift === "night" ? shift : "all";
  const [types, people, fundings, allocations, shifts, reports, wallets, devices] = await Promise.all([
    readAll<MoneyType>((a, b) => supabase.from("balance_types").select("id,name,active").eq("company_id", actor.company_id).order("id").range(a, b)),
    readAll<Person>((a, b) => supabase.from("profiles").select("id,full_name,role,active").eq("company_id", actor.company_id).order("id").range(a, b)),
    readAll<Transfer>((a, b) => supabase.from("fundings_app").select("id,confirmer_id,balance_type_id,amount,period,created_by,created_at,business_date,reference,notes").eq("company_id", actor.company_id).eq("business_date", day).order("id").range(a, b)),
    readAll<Transfer>((a, b) => supabase.from("allocations_app").select("id,cashier_id,device_shift_id,balance_type_id,amount,created_by,created_at,business_date,reference,notes").eq("company_id", actor.company_id).eq("business_date", day).order("id").range(a, b)),
    readAll<Shift>((a, b) => supabase.from("device_shifts").select("id,device_id,cashier_id,period,status").eq("company_id", actor.company_id).eq("business_date", day).order("id").range(a, b)),
    readAll<MoneyReport>((a, b) => supabase.rpc("staff_daily_money_summary", { p_date: day, p_shift: null }).order("actor_id").order("shift_id").order("period").order("balance_type_id").range(a, b)),
    readAll<Wallet>((a, b) => supabase.rpc("simple_cashier_wallet_summary", { p_date: day, p_shift: null }).order("shift_id").order("balance_type_id").range(a, b)),
    readAll<{ id: string; name: string }>((a, b) => supabase.from("devices").select("id,name").eq("company_id", actor.company_id).order("id").range(a, b)),
  ]);
  const ids = [...fundings, ...allocations].map((entry) => entry.id);
  const corrections = await latestTransferCorrections(supabase, ids);
  const excluded = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 50) {
    const events = await readAll<{ target_id: string; excluded: boolean }>((a, b) => supabase.from("reconciliation_exclusion_events").select("target_id,excluded").eq("company_id", actor.company_id).in("target_id", ids.slice(offset, offset + 50)).order("id", { ascending: false }).range(a, b));
    const seen = new Set<string>();
    for (const event of events) {
      if (seen.has(event.target_id)) continue;
      seen.add(event.target_id);
      if (event.excluded) excluded.add(event.target_id);
    }
  }
  const rows = buildReconciliation({ fundings, allocations, shifts, reports, wallets, corrections, excluded })
    .filter((row) => period === "all" || row.period === period || row.period === "unknown");
  const personName = (id: string) => people.find((person) => person.id === id)?.full_name ?? "Unknown team member";
  const typeName = (id: string) => types.find((type) => type.id === id)?.name ?? "Unknown money type";
  const show = (amount: bigint, id: string) => formatBalanceAmount(decimal(amount), typeName(id));
  const periodName = (value: string) => value === "unknown" ? "Unknown shift" : shiftDisplayLabel(value);
  const sorted = rows.filter((row) => !deviceId || row.shift?.device_id === deviceId)
    .sort((a, b) => personName(a.personId).localeCompare(personName(b.personId)) || a.period.localeCompare(b.period) || typeName(a.typeId).localeCompare(typeName(b.typeId)));
  function amountClass(row: Comparison, check: "receipt" | "balance") {
    if (!row.report || row.issues.length) return "";
    const value = check === "receipt" ? row.difference : row.balanceDifference;
    return value === BigInt(0) ? styles.amountMatched : value === null ? "" : styles.amountDifference;
  }
  function difference(row: Comparison) {
    if (row.status === "review") return <span title={row.issues.join(" ")}>Check records</span>;
    if (row.difference === null) return "No report";
    const receipt = row.difference === BigInt(0) ? null
      : <>{show(row.difference < BigInt(0) ? -row.difference : row.difference, row.typeId)} <span className={styles.issueNote}>({row.difference < BigInt(0) ? "less" : "more"} received)</span></>;
    const balance = row.balanceDifference === null || row.balanceDifference === BigInt(0) ? null
      : <>{show(row.balanceDifference < BigInt(0) ? -row.balanceDifference : row.balanceDifference, row.typeId)} <span className={styles.issueNote}>({row.balanceDifference < BigInt(0) ? "more" : "less"} left than expected)</span></>;
    if (!receipt && !balance) return show(BigInt(0), row.typeId);
    return <>{receipt}{receipt && balance ? "; " : null}{balance}</>;
  }
  function comparisonTable(stage: Comparison["stage"]) {
    const entries = sorted.filter((row) => row.stage === stage);
    return <section className={"span12 " + styles.sheet}>
      <h2>{stage === "confirmer" ? "Confirmer report" : "Cashier report"}</h2>
      <div className={styles.scroll} tabIndex={0} role="region" aria-label={stage === "confirmer" ? "Confirmer comparison table" : "Cashier comparison table"}>
        <table className={styles.table}>
          <thead><tr>
            <th scope="col">{stage === "confirmer" ? "Confirmer" : "Cashier / device"}</th>
            <th scope="col">Shift</th>
            <th scope="col">Money type</th>
            <th scope="col" className={styles.number}>{stage === "confirmer" ? "Admin sent" : "Confirmer sent"}</th>
            <th scope="col" className={styles.number}>{stage === "confirmer" ? "Confirmer reported received" : "Cashier reported received"}</th>
            {stage === "confirmer" && <th scope="col" className={styles.number}>Sent to cashiers</th>}
            <th scope="col" className={styles.number}>{stage === "confirmer" ? "Confirmer reported left" : "Cashier reported left"}</th>
            <th scope="col" className={styles.number}>Difference</th>
          </tr></thead>
          <tbody>{entries.length ? entries.map((row) => <tr key={row.key}>
            <th scope="row">{personName(row.personId)}{row.shift && <small>{devices.find((device) => device.id === row.shift?.device_id)?.name ?? "Unknown device"}</small>}</th>
            <td>{periodName(row.period)}</td>
            <td>{typeName(row.typeId)}</td>
            <td className={`${styles.number} ${amountClass(row, "receipt")}`}>{show(row.sent, row.typeId)}</td>
            <td className={`${styles.number} ${amountClass(row, "receipt")}`}>{row.report ? formatBalanceAmount(row.report.received, typeName(row.typeId)) : "—"}</td>
            {stage === "confirmer" && <td className={`${styles.number} ${amountClass(row, "balance")}`}>{show(row.outgoing.filter((entry) => !excluded.has(entry.id)).reduce((total, entry) => total + cents(corrections.get(entry.id) ?? entry.amount), BigInt(0)), row.typeId)}</td>}
            <td className={`${styles.number} ${stage === "confirmer" ? amountClass(row, "balance") : ""}`}>{row.report ? formatBalanceAmount(row.report.remaining, typeName(row.typeId)) : "—"}</td>
            <td className={styles.number + " " + styles[row.status]}>{difference(row)}</td>
          </tr>) : <tr><td colSpan={stage === "confirmer" ? 8 : 7} className={styles.empty}>No records for this date and shift.</td></tr>}</tbody>
        </table>
      </div>
    </section>;
  }
  return <div className={"grid " + styles.page}>
    {showToolbar && <div className="admin-report-toolbar span12"><form action="/dashboard/reconciliation" className="admin-date-form">
      <label>Business date<input type="date" name="date" defaultValue={day} required /></label>
      <label>Shift<select name="shift" defaultValue={period}><option value="all">All shifts</option><option value="morning">Morning (8am–5pm)</option><option value="night">Night (5pm–8am)</option></select></label>
      <button className="btn secondary">View</button>
    </form></div>}
    {(!stage || stage === "confirmer") && comparisonTable("confirmer")}
    {(!stage || stage === "cashier") && comparisonTable("cashier")}
    <p className={"span12 " + styles.note}>{stage === "cashier"
      ? "Difference compares confirmer sent with cashier reported received. Cashier reported left is shown separately; — means no report."
      : "Difference checks admin sent against confirmer reported received, and confirmer reported received − sent to cashiers − confirmer reported left. — means no report."}</p>
  </div>;
}
