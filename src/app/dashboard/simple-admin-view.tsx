import Link from "next/link";
import { SendMoneyModal } from "@/components/send-money-modal";
import { DashboardTabs } from "@/components/dashboard-tabs";
import { recordFundingBatch } from "@/app/actions";
import { AllocationRequestId } from "@/components/allocation-request-id";
import { AmountInput } from "@/components/amount-input";
import { SubmitButton } from "@/components/submit-button";
import { Badge, Card, Empty } from "@/components/ui";
import { businessToday, currentShiftPeriod, displayTime, shiftDisplayLabel, subscriptionActive } from "@/lib/format";
import { formatBalanceAmount } from "@/lib/amount-format";
import { latestTransferCorrections } from "@/lib/latest-transfer-corrections";
import { ReconciliationView } from "./reconciliation-view";
import { AdminShiftBalances, type ReportedShiftBalance } from "./admin-shift-balances";
import { isCreditedTransfer, transferEvents, transferState } from "@/lib/transfer-state";
import type { Actor } from "@/lib/auth";
import type { createClient } from "@/lib/supabase/server";
import type { Company } from "./views";

type Client = Awaited<ReturnType<typeof createClient>>;
type Type = { id: string; name: string; active: boolean };
type Person = { id: string; full_name: string; role: string; active: boolean };
type Entry = { id: string; balance_type_id: string; amount: string; business_date: string; period?: string; created_at: string; recipient_before: string | null; recipient_after: string | null; confirmer_id?: string; cashier_id?: string; device_shift_id?: string | null; created_by?: string };
type ShiftSummaryRow = { confirmer_id: string; period: string; balance_type_id: string; boss_sent: string };

export async function SimpleAdminView({ supabase, actor, company, section, date, shift, deviceId }: { supabase: Client; actor: Actor; company: Company; section: "overview" | "operations" | "cashiers"; date?: string; shift?: string; deviceId?: string }) {
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : businessToday(company.timezone);
  const historyDate = section === "operations" ? date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null : day;
  const shiftFilter = shift === "morning" || shift === "night" ? shift : section === "overview" ? currentShiftPeriod(company.timezone) : "all";
  const [typeResult, peopleResult, shiftSummaryResult, fundingResult, allocationResult, shiftsResult, devicesResult, summaryResult, reportResult, totalsResult, balanceResult, confirmerAssignmentResult] = await Promise.all([
    supabase.from("balance_types").select("id,name,active").eq("company_id", actor.company_id).order("name"),
    supabase.from("profiles").select("id,full_name,role,active").eq("company_id", actor.company_id).order("full_name"),
    supabase.rpc("admin_confirmer_shift_summary", { p_date: day }),
    supabase.from("fundings_app").select("id,balance_type_id,amount,business_date,period,created_at,recipient_before,recipient_after,confirmer_id,created_by").eq("company_id", actor.company_id).match(historyDate ? { business_date: historyDate } : {}).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(100),
    supabase.from("allocations_app").select("id,balance_type_id,amount,business_date,created_at,recipient_before,recipient_after,cashier_id,device_shift_id,created_by").eq("company_id", actor.company_id).match(historyDate ? { business_date: historyDate } : {}).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(100),
    supabase.from("device_shifts").select("id,device_id,cashier_id,period,status").eq("company_id", actor.company_id).eq("business_date", day),
    supabase.from("devices").select("id,name").eq("company_id", actor.company_id),
    supabase.rpc("simple_cashier_wallet_summary", { p_date: day, p_shift: null }),
    supabase.rpc("staff_daily_money_summary", { p_date: day, p_shift: null }),
    supabase.rpc("cashier_transfer_totals", { p_date: day }),
    section === "overview" ? supabase.from("reported_shift_balances").select("actor_id,device_id,period,balance_type_id,opening_amount,closing_amount").eq("company_id", actor.company_id).eq("business_date", day) : Promise.resolve({ data: [], error: null }),
    supabase.from("confirmer_shift_assignments").select("confirmer_id,period").eq("company_id", actor.company_id),
  ]);
  for (const result of [typeResult, peopleResult, shiftSummaryResult, fundingResult, allocationResult, shiftsResult, devicesResult, summaryResult, reportResult, totalsResult, balanceResult, confirmerAssignmentResult]) if (result.error) throw result.error;
  const types = ((typeResult.data ?? []) as Type[]).filter((type) => type.active);
  const people = (peopleResult.data ?? []) as Person[];
  const confirmers = people.filter((person) => person.role === "confirmer" && person.active);
  const confirmerAssignments = (confirmerAssignmentResult.data ?? []) as { confirmer_id: string; period: string }[];
  const availableConfirmers = confirmers.filter(person => !confirmerAssignments.some(item => item.confirmer_id === person.id) || confirmerAssignments.some(item => item.confirmer_id === person.id && item.period === shiftFilter));
  const shiftSummaries = (shiftSummaryResult.data ?? []) as ShiftSummaryRow[];
  const fundings = ((fundingResult.data ?? []) as Entry[]).filter((entry) => types.some((type) => type.id === entry.balance_type_id));
  const allocations = ((allocationResult.data ?? []) as Entry[]).filter((entry) => types.some((type) => type.id === entry.balance_type_id));
  const shifts = (shiftsResult.data ?? []) as { id: string; device_id: string; cashier_id: string; period: string; status: string }[];
  const devices = (devicesResult.data ?? []) as { id: string; name: string }[];
  const summaries = (summaryResult.data ?? []) as { shift_id: string; balance_type_id: string; opening: string; received: string; last_wallet: string | null }[];
  const reports = (reportResult.data ?? []) as { actor_id: string; shift_id: string | null; period: string; balance_type_id: string; received: string; remaining: string }[];
  const totals = ((totalsResult.data ?? []) as { confirmer_id: string; cashier_id: string; period: string; device_id: string | null; balance_type_id: string; amount: string }[]).filter((item) =>
    types.some((type) => type.id === item.balance_type_id)
    && (shiftFilter === "all" || (item.period ?? "morning") === shiftFilter),
  );
  const fundingIds = fundings.map((entry) => entry.id);
  const allocationIds = allocations.map((entry) => entry.id);
  const allocationShiftIds = Array.from(new Set(allocations.flatMap((entry) => entry.device_shift_id ? [entry.device_shift_id] : [])));
  const [corrections, events, receiptsResult, acksResult, allocationShiftsResult] = await Promise.all([
    latestTransferCorrections(supabase, [...fundingIds, ...allocationIds]),
    transferEvents(supabase, fundingIds, allocationIds),
    fundingIds.length ? supabase.from("receipts_app").select("funding_id").in("funding_id", fundingIds) : Promise.resolve({ data: [], error: null }),
    allocationIds.length ? supabase.from("acknowledgements").select("allocation_id,status").in("allocation_id", allocationIds) : Promise.resolve({ data: [], error: null }),
    allocationShiftIds.length ? supabase.from("device_shifts").select("id,period").in("id", allocationShiftIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (receiptsResult.error) throw receiptsResult.error;
  if (acksResult.error) throw acksResult.error;
  if (allocationShiftsResult.error) throw allocationShiftsResult.error;
  const receipts = new Set((receiptsResult.data ?? []).map((entry) => entry.funding_id));
  const acks = (acksResult.data ?? []) as { allocation_id: string; status: string }[];
  const shiftPeriodMap = new Map(((allocationShiftsResult.data ?? []) as { id: string; period: string }[]).map((item) => [item.id, item.period]));
  const periodOfEntry = (entry: Entry) => entry.confirmer_id ? (entry.period ?? "morning") : (entry.device_shift_id ? (shiftPeriodMap.get(entry.device_shift_id) ?? "morning") : "morning");
  const recipientCredited = (entry: Entry) => {
    if (entry.confirmer_id) return receipts.has(entry.id) || isCreditedTransfer(transferState(events.events, events.reviews, "funding", entry.id).status);
    const ack = acks.find((item) => item.allocation_id === entry.id);
    return ack ? ack.status === "received" : isCreditedTransfer(transferState(events.events, events.reviews, "allocation", entry.id).status);
  };
  const effective = (entry: Entry) => corrections.get(entry.id) ?? entry.amount;
  const nameOf = (id?: string) => people.find((person) => person.id === id)?.full_name ?? "Team member";
  const typeName = (id: string) => types.find((type) => type.id === id)?.name ?? "Balance";
  const deviceName = (id?: string | null) => devices.find((device) => device.id === id)?.name;
  const show = (value: string | null, name: string) => value === null ? "Not entered" : formatBalanceAmount(value, name);
  const cashierRows = summaries.flatMap((entry) => {
    const shiftRow = shifts.find((item) => item.id === entry.shift_id);
    return shiftRow && types.some((type) => type.id === entry.balance_type_id) && (shiftFilter === "all" || shiftRow.period === shiftFilter)
      ? [{ shift: shiftRow, entry }]
      : [];
  });
  if (deviceId) {
    return <div className="grid simple-workspace">
      <div className="admin-report-toolbar span12"><form action="/dashboard" className="admin-date-form">
        <input type="hidden" name="device" value={deviceId} />
        <input type="hidden" name="shift" value={shiftFilter} />
        <label>Business date <input type="date" name="date" defaultValue={day} required /></label>
        <button className="btn secondary">View</button>
      </form></div>
      <DashboardTabs label="Shift" active={shiftFilter} items={[
        { key: "morning", label: "Morning (8am–5pm)", href: `/dashboard?device=${deviceId}&shift=morning&date=${day}` },
        { key: "night", label: "Night (5pm–8am)", href: `/dashboard?device=${deviceId}&shift=night&date=${day}` },
      ]} />
      <div className="span12">{await ReconciliationView({ supabase, actor, company, date: day, shift: shiftFilter, stage: "cashier", deviceId, showToolbar: false })}</div>
      <AdminShiftBalances rows={(balanceResult.data ?? []) as ReportedShiftBalance[]} people={people} types={types} deviceId={deviceId} period={shiftFilter} />
    </div>;
  }
  const basePath = section === "overview" ? "/dashboard" : `/dashboard/${section}`;
  const shiftParam = shiftFilter !== "all" ? `&shift=${shiftFilter}` : "";
  const recentRecords = [...fundings, ...allocations]
    .filter((entry) => shiftFilter === "all" || periodOfEntry(entry) === shiftFilter)
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
    .slice(0, 100);
  const sendForm = (availableConfirmers.length && types.length ? (
    <form action={recordFundingBatch} className="funding-table-form" data-managed-submit>
      <input type="hidden" name="return_to" value={`${basePath}?date=${day}${shiftParam}`} />
      <input type="hidden" name="business_date" value={day} />
      <input type="hidden" name="period" value={shiftFilter} />
      <AllocationRequestId actorId={actor.id} date={day} kind="funding" scope={`batch:${shiftFilter}`} />
      <p className="tiny">{shiftDisplayLabel(shiftFilter, true)} · {day}. Saved totals are shown below. Enter only new amounts to add.</p>
      <div className="tablewrap"><table className="table"><thead><tr><th scope="col">Confirmer</th>{types.map((type) => <th scope="col" key={type.id}>{type.name}</th>)}</tr></thead><tbody>
        {availableConfirmers.map((person) => <tr key={person.id}><th scope="row">{person.full_name}</th>{types.map((type) => <td key={type.id}>
          <div className="funding-saved-amount">Sent: {formatBalanceAmount(shiftSummaries.find((row) => row.confirmer_id === person.id && row.period === shiftFilter && row.balance_type_id === type.id)?.boss_sent ?? "0", type.name)}</div>
          <label className="sr-only" htmlFor={`funding-${person.id}-${type.id}`}>{person.full_name} · {type.name} additional amount sent</label>
          <AmountInput id={`funding-${person.id}-${type.id}`} name={`amount:${person.id}:${type.id}`} min="0" placeholder="Add amount" />
        </td>)}</tr>)}
      </tbody></table></div>
      <SubmitButton pendingLabel="Saving notes…" disabled={!subscriptionActive(company)}>Add amounts</SubmitButton>
    </form>
  ) : <Empty text="Add an active confirmer and a money type first." />);
  return <div className="grid simple-workspace">
    <div className="admin-report-toolbar span12">
      <form action={basePath} className="admin-date-form">
        <label>Business date <input type="date" name="date" defaultValue={historyDate ?? ""} /></label>
        {section === "overview" && <input type="hidden" name="shift" value={shiftFilter} />}
        {section !== "overview" && <label>
          Shift
          <select name="shift" defaultValue={shiftFilter}>
            <option value="all">All shifts</option>
            <option value="morning">Morning (8am–5pm)</option>
            <option value="night">Night (5pm–8am)</option>
          </select>
        </label>}
        <button className="btn secondary">View</button>
        {section === "operations" && (historyDate || shiftFilter !== "all") && <Link href="/dashboard/operations">Clear filters</Link>}
      </form>
      {section !== "operations" && <SendMoneyModal key={`${section}:${day}:${shiftFilter}`}>{sendForm}</SendMoneyModal>}
    </div>
    {section === "overview" && <DashboardTabs label="Shift" active={shiftFilter} items={[
      { key: "morning", label: "Morning (8am–5pm)", href: `/dashboard?shift=morning&date=${day}` },
      { key: "night", label: "Night (5pm–8am)", href: `/dashboard?shift=night&date=${day}` },
    ]} />}
    {section === "cashiers" && <DashboardTabs label="Daily reports" active={section} items={[{ key: "overview", label: "Confirmers", href: `/dashboard?date=${day}${shiftParam}` }, { key: "cashiers", label: "Cashiers", href: `/dashboard/cashiers?date=${day}${shiftParam}` }]} />}
    {section === "overview" && <div className="span12">{await ReconciliationView({ supabase, actor, company, date: day, shift: shiftFilter, stage: "confirmer", showToolbar: false })}</div>}
    {section === "overview" && <AdminShiftBalances rows={(balanceResult.data ?? []) as ReportedShiftBalance[]} people={people} types={types} period={shiftFilter} bossSent={shiftSummaries} cashierSent={totals} />}
    {section === "cashiers" && <Card title="Confirmer reports by cashier" description="Amounts each confirmer reported sending to each cashier, separated by shift.">
      {totals.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Confirmer</th><th>Cashier</th><th>Shift</th><th>Money type</th><th>Reported sent</th></tr></thead><tbody>{totals.map((item) => <tr key={`${item.confirmer_id}:${item.cashier_id}:${item.period}:${item.device_id ?? ""}:${item.balance_type_id}`}><td>{nameOf(item.confirmer_id)}</td><td>{nameOf(item.cashier_id)}{deviceName(item.device_id) ? <span className="tiny"> · {deviceName(item.device_id)}</span> : null}</td><td><Badge tone={item.period === "morning" ? "warn" : "neutral"}>{shiftDisplayLabel(item.period)}</Badge></td><td>{typeName(item.balance_type_id)}</td><td>{formatBalanceAmount(item.amount, typeName(item.balance_type_id))}</td></tr>)}</tbody></table></div> : <Empty text="No amounts reported sent to cashiers for this day." />}
    </Card>}
    {section === "cashiers" && <details className="admin-report-breakdown span12"><summary>View confirmer reports by cashier</summary><Card title="Confirmer reports by cashier" description="Totals reported by confirmers for each cashier, separated by shift.">{totals.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Confirmer</th><th>Cashier</th><th>Shift</th><th>Money type</th><th>Reported sent</th></tr></thead><tbody>{totals.map((item) => <tr key={`${item.confirmer_id}:${item.cashier_id}:${item.period}:${item.device_id ?? ""}:${item.balance_type_id}`}><td>{nameOf(item.confirmer_id)}</td><td>{nameOf(item.cashier_id)}{deviceName(item.device_id) ? <span className="tiny"> · {deviceName(item.device_id)}</span> : null}</td><td><Badge tone={item.period === "morning" ? "warn" : "neutral"}>{shiftDisplayLabel(item.period)}</Badge></td><td>{typeName(item.balance_type_id)}</td><td>{formatBalanceAmount(item.amount, typeName(item.balance_type_id))}</td></tr>)}</tbody></table></div> : <Empty text="No amounts reported sent to cashiers for this day." />}</Card></details>}
    {section === "cashiers" && <Card title="Cashier reports" description="Received and remaining amounts reported by each cashier after their shift.">
      {cashierRows.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Cashier</th><th>Device</th><th>Shift</th><th>Money type</th><th>Confirmer reported sent</th><th>Cashier reported received</th><th>Money left</th></tr></thead><tbody>{cashierRows.map((row) => { const name = typeName(row.entry.balance_type_id); const report = reports.find((item) => item.shift_id === row.shift.id && item.balance_type_id === row.entry.balance_type_id); return <tr key={row.shift.id + row.entry.balance_type_id}><td>{nameOf(row.shift.cashier_id)}</td><td>{deviceName(row.shift.device_id) ?? "Device"}</td><td><Badge tone={row.shift.period === "morning" ? "warn" : "neutral"}>{shiftDisplayLabel(row.shift.period)}</Badge></td><td>{name}</td><td>{formatBalanceAmount(row.entry.received, name)}</td><td>{show(report?.received ?? null, name)}</td><td>{show(report?.remaining ?? row.entry.last_wallet, name)}</td></tr>; })}</tbody></table></div> : <Empty text="No cashier shift reports have been recorded for this day." />}
    </Card>}
    {section === "operations" && <Card title="Recent records" description={historyDate ? "Latest 100 boss notes and confirmer-to-cashier reports for the selected day." : "Latest 100 boss notes and confirmer-to-cashier reports across all dates."}>
      {recentRecords.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Date</th><th>Shift</th><th>Recorded by</th><th>For</th><th>Money type</th><th>Amount</th><th>When</th></tr></thead><tbody>{recentRecords.map((entry) => { const name = typeName(entry.balance_type_id); const entryPeriod = periodOfEntry(entry); return <tr key={entry.id}><td>{entry.business_date}</td><td><Badge tone={entryPeriod === "morning" ? "warn" : "neutral"}>{shiftDisplayLabel(entryPeriod)}</Badge></td><td>{nameOf(entry.created_by)}</td><td>{nameOf(entry.confirmer_id ?? entry.cashier_id)}</td><td>{name}</td><td>{formatBalanceAmount(effective(entry), name)}{!recipientCredited(entry) && <small> · Older entry not included in totals</small>}</td><td>{displayTime(entry.created_at, company.timezone)}</td></tr>; })}</tbody></table></div> : <Empty text="No records entered yet." />}
    </Card>}
  </div>;
}
