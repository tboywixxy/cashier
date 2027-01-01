
import { businessToday, shiftDisplayLabel } from "@/lib/format";
import { vodaRoutingError } from "@/lib/voda-routing";
import { formatBalanceAmount } from "@/lib/amount-format";
import { cents } from "@/lib/money.mjs";
import { latestTransferCorrections } from "@/lib/latest-transfer-corrections";
import { buildReconciliation, decimal, type Comparison, type MoneyType, type Person, type Transfer, type Shift, type MoneyReport, type Wallet } from "@/lib/admin-reconciliation";
import { AdminReportRow } from "./admin-report-row";
import { AdminVodaForm } from "./admin-voda-form";
import { ClearRecordsButton } from "@/components/clear-records-button";
import type { ReportClearTarget } from "@/lib/report-clear";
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
    if (result.error) throw vodaRoutingError(result.error, true);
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
  const [types, people, fundings, allocations, shifts, reports, wallets, devices, acceptedResult, struckResult] = await Promise.all([
    readAll<MoneyType>((a, b) => supabase.from("balance_types").select("id,name,active,confirmer_enabled").eq("company_id", actor.company_id).order("id").range(a, b)),
    readAll<Person>((a, b) => supabase.from("profiles").select("id,full_name,role,active").eq("company_id", actor.company_id).order("id").range(a, b)),
    readAll<Transfer>((a, b) => supabase.from("fundings_app").select("id,confirmer_id,balance_type_id,amount,period,created_by,created_at,business_date,reference,notes").eq("company_id", actor.company_id).eq("business_date", day).order("id").range(a, b)),
    readAll<Transfer>((a, b) => supabase.from("allocations_app").select("id,cashier_id,device_shift_id,balance_type_id,amount,created_by,created_at,business_date,reference,notes").eq("company_id", actor.company_id).eq("business_date", day).order("id").range(a, b)),
    readAll<Shift>((a, b) => supabase.from("device_shifts").select("id,device_id,cashier_id,period,status").eq("company_id", actor.company_id).eq("business_date", day).order("id").range(a, b)),
    readAll<MoneyReport>((a, b) => supabase.rpc("staff_daily_money_summary", { p_date: day, p_shift: null }).order("actor_id").order("shift_id").order("period").order("balance_type_id").range(a, b)),
    readAll<Wallet>((a, b) => supabase.rpc("simple_cashier_wallet_summary", { p_date: day, p_shift: null }).order("shift_id").order("balance_type_id").range(a, b)),
    readAll<{ id: string; name: string }>((a, b) => supabase.from("devices").select("id,name").eq("company_id", actor.company_id).order("id").range(a, b)),
    supabase.from("accepted_report_differences").select("stage,period,person_id,shift_id,balance_type_id").eq("company_id", actor.company_id).eq("business_date", day),
    supabase.from("struck_report_rows").select("stage,period,person_id,shift_id,balance_type_id").eq("company_id", actor.company_id).eq("business_date", day),
  ]);
  const acceptedRows = acceptedResult.error ? [] : (acceptedResult.data ?? []) as { stage: string; period: string; person_id: string | null; shift_id: string | null; balance_type_id: string }[];
  const struckRows = struckResult.error ? [] : (struckResult.data ?? []) as { stage: string; period: string; person_id: string | null; shift_id: string | null; balance_type_id: string }[];
  const rowMarkerKey = (stageName: string, shiftPeriod: string, personId: string | null, shiftId: string | null, typeId: string) =>
    JSON.stringify(stageName === "cashier" && shiftId ? [stageName, shiftPeriod, shiftId, typeId] : [stageName, shiftPeriod, personId ?? "unclaimed", null, typeId]);
  const acceptedKeys = new Set(acceptedRows.map((entry) => rowMarkerKey(entry.stage, entry.period, entry.person_id, entry.shift_id ?? null, entry.balance_type_id)));
  const struckKeys = new Set(struckRows.map((entry) => rowMarkerKey(entry.stage, entry.period, entry.person_id, entry.shift_id ?? null, entry.balance_type_id)));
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
  const adminSenderIds = new Set(people.filter(person => person.role === "company_admin").map(person => person.id));
  const rows = buildReconciliation({ fundings, allocations, shifts, reports, wallets, corrections, excluded, adminSenderIds })
    .filter((row) => period === "all" || row.period === period || row.period === "unknown");
  const personName = (id: string) => id === "unclaimed" ? "Name" : (people.find((person) => person.id === id)?.full_name ?? "Unknown team member");
  const typeName = (id: string) => types.find((type) => type.id === id)?.name ?? "Unknown money type";
  const show = (amount: bigint, id: string) => formatBalanceAmount(decimal(amount), typeName(id));
  const periodName = (value: string) => value === "unknown" ? "Unknown shift" : shiftDisplayLabel(value);
  const sorted = rows.filter((row) => !deviceId || row.shift?.device_id === deviceId)
    .sort((a, b) => personName(a.personId).localeCompare(personName(b.personId)) || a.period.localeCompare(b.period) || typeName(a.typeId).localeCompare(typeName(b.typeId)));
  function isAccepted(row: Comparison) {
    return acceptedKeys.has(rowMarkerKey(row.stage, row.period, row.personId, row.shift?.id ?? null, row.typeId));
  }
  function isStruck(row: Comparison) {
    return struckKeys.has(rowMarkerKey(row.stage, row.period, row.personId, row.shift?.id ?? null, row.typeId));
  }
  function amountClass(row: Comparison, check: "receipt" | "balance") {
    if (!row.report || row.issues.length) return "";
    const value = check === "receipt" ? row.difference : row.balanceDifference;
    if (value === null) return "";
    if (value === BigInt(0)) return styles.amountMatched;
    if (check === "balance" && isAccepted(row)) return styles.amountAccepted;
    return styles.amountDifference;
  }
  const returnTo = deviceId
    ? `/dashboard?device=${deviceId}&shift=${period === "all" ? "morning" : period}&date=${day}`
    : showToolbar
      ? `/dashboard/reconciliation?date=${day}&shift=${period}`
      : `/dashboard?shift=${period === "all" ? "morning" : period}&date=${day}`;
  const selectedDevice = devices.find(device => device.id === deviceId);
  const selectedShift = shifts.find(item => item.device_id === deviceId && item.period === period);
  function comparisonTable(stage: Comparison["stage"]) {
    const entries = sorted.filter((row) => row.stage === stage);
    const clearTargets = new Map<string, ReportClearTarget>();
    for (const row of entries) {
      if (row.period !== "morning" && row.period !== "night") continue;
      if (stage === "cashier" && !row.shift) continue;
      const deviceName = row.shift ? devices.find((device) => device.id === row.shift?.device_id)?.name ?? "Device" : null;
      clearTargets.set(`${row.personId}:${row.shift?.id ?? ""}:${row.period}`, {
        stage, day, period: row.period, personId: row.personId === "unclaimed" ? null : row.personId,
        shiftId: row.shift?.id,
        label: `${row.personId === "unclaimed" ? "No cashier name" : personName(row.personId)}${deviceName ? ` · ${deviceName}` : ""} · ${periodName(row.period)}`,
      });
    }
    return <section className={"span12 " + styles.sheet}>
      <div className="report-clear-heading"><h2>{stage === "confirmer" ? "Confirmer report" : "Cashier report"}</h2><ClearRecordsButton targets={[...clearTargets.values()]} /></div>
      <div className={styles.scroll} tabIndex={0} role="region" aria-label={stage === "confirmer" ? "Confirmer comparison table" : "Cashier comparison table"}>
        <table className={styles.table}>
          <thead><tr>
            <th scope="col">{stage === "confirmer" ? "Confirmer" : "Cashier / device"}</th>
            <th scope="col">Shift</th>
            <th scope="col">Money type</th>
            <th scope="col" className={styles.number}>{stage === "confirmer" ? "Confirmer reported opening balance" : "Cashier reported opening balance"}</th>
            <th scope="col" className={styles.number}>{stage === "confirmer" ? "Admin sent" : "Confirmer reported sent"}</th>
            <th scope="col" className={styles.number}>{stage === "confirmer" ? "Confirmer reported received" : "Cashier reported received"}</th>
            {stage === "confirmer" ? <th scope="col" className={styles.number}>Confirmer reported sent to cashiers</th> : <th scope="col" className={styles.number}>Cashier reported spent</th>}
            <th scope="col" className={styles.number}>Expected closing</th>
            <th scope="col" className={styles.number}>{stage === "confirmer" ? "Confirmer reported closing balance" : "Cashier reported closing balance"}</th>
            <th scope="col" className={styles.number}>Difference</th>
            <th scope="col"><span className="sr-only">Edit</span></th>
          </tr></thead>
          <tbody>{entries.length ? entries.map((row) => {
            const name = typeName(row.typeId);
            const outgoingTotal = row.outgoing.filter((entry) => !excluded.has(entry.id)).reduce((total, entry) => total + cents(corrections.get(entry.id) ?? entry.amount), BigInt(0));
            const canEdit = (row.period === "morning" || row.period === "night") && (stage === "confirmer" || !!row.shift);
            const absDiff = row.balanceDifference === null ? null : row.balanceDifference < BigInt(0) ? -row.balanceDifference : row.balanceDifference;
            const accepted = isAccepted(row);
            const struck = isStruck(row);
            return <tr key={row.key} className={struck ? styles.rowStruck : undefined}>
              <th scope="row">{personName(row.personId)}{row.shift && <small>{devices.find((device) => device.id === row.shift?.device_id)?.name ?? "Unknown device"}</small>}</th>
              <td className={styles.shiftCell}>{periodName(row.period)}</td>
              <td data-label="Money type">{name}</td>
              <AdminReportRow
                stage={stage}
                day={day}
                period={row.period}
                personId={row.personId}
                shiftId={row.shift?.id}
                typeId={row.typeId}
                typeName={name}
                returnTo={returnTo}
                openingRaw={row.report?.opening}
                openingDisplay={row.report?.opening != null ? formatBalanceAmount(row.report.opening, name) : "—"}
                sentRaw={decimal(row.sent)}
                sentDisplay={show(row.sent, row.typeId)}
                receivedRaw={row.report?.received}
                receivedDisplay={row.report ? formatBalanceAmount(row.report.received, name) : "—"}
                outgoingDisplay={show(outgoingTotal, row.typeId)}
                spentRaw={row.report?.spent}
                spentDisplay={row.report?.spent != null ? formatBalanceAmount(row.report.spent, name) : "—"}
                expectedDisplay={row.expectedClosing !== null ? show(row.expectedClosing, row.typeId) : "—"}
                remainingRaw={row.report?.remaining}
                remainingDisplay={row.report ? formatBalanceAmount(row.report.remaining, name) : "—"}
                differenceDisplay={absDiff !== null ? show(absDiff, row.typeId) : "—"}
                hasBalanceDifference={absDiff !== null && absDiff !== BigInt(0)}
                accepted={accepted}
                struck={struck}
                receiptClass={amountClass(row, "receipt")}
                balanceClass={amountClass(row, "balance")}
                editable={canEdit}
              />
            </tr>;
          }) : <tr><td colSpan={11} className={styles.empty}>No records for this date and shift.</td></tr>}</tbody>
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
    {selectedDevice && period !== "all" && stage === "cashier" && types.filter(type => type.active && type.confirmer_enabled === false).map(type => {
      const total = allocations.filter(entry => entry.device_shift_id === selectedShift?.id && entry.balance_type_id === type.id && adminSenderIds.has(entry.created_by) && !excluded.has(entry.id))
        .reduce((sum, entry) => sum + cents(corrections.get(entry.id) ?? entry.amount), BigInt(0));
      return <AdminVodaForm key={`${day}:${period}:${selectedDevice.id}:${type.id}`} day={day} period={period} deviceId={selectedDevice.id} deviceName={selectedDevice.name}
        typeId={type.id} typeName={type.name} total={decimal(total)} enabled={day <= businessToday(company.timezone)} />;
    })}
    {(!stage || stage === "confirmer") && comparisonTable("confirmer")}
    {(!stage || stage === "cashier") && comparisonTable("cashier")}
    <p className={"span12 " + styles.note}>{stage === "cashier"
      ? "Green means amounts match; red means a mismatch. Expected closing = Cashier reported opening balance + Confirmer reported sent − Cashier reported spent; — means no report."
      : "Green means amounts match; red means a mismatch. Expected closing = Confirmer reported opening balance + Confirmer reported received − Confirmer reported sent to cashiers; — means no report."}</p>
  </div>;
}
