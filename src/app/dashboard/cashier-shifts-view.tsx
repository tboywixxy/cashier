import { closeDeviceShift, prepareDeviceShift } from "@/app/actions";
import Link from "next/link";
import { DeviceShiftOpening } from "@/components/device-shift-opening";
import { TransferResponse } from "@/components/transfer-response";
import { transferEvents, transferState } from "@/lib/transfer-state";
import { ConfirmForm } from "@/components/confirm-form";
import { SubmitButton } from "@/components/submit-button";
import { Badge, Card, Empty, Field } from "@/components/ui";
import { businessToday, displayTime, transferTimeIssue } from "@/lib/format";
import type { Actor } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { cents } from "@/lib/money.mjs";
import { formatSignedCents } from "@/lib/reconciliation.mjs";
import { ShiftReportForm } from "@/components/shift-report-form";
import { CashierShiftTabs } from "@/components/cashier-shift-tabs";
import { formatAmount } from "@/lib/amount-format";

type Client = Awaited<ReturnType<typeof createClient>>;
type Shift = { id: string; device_id: string; business_date: string; period: string; status: string };
type Assignment = { id: string; device_id: string; period: string };
type BalanceType = { id: string; name: string; active: boolean };
const shiftStatus: Record<string, string> = { assigned: "Not started", open: "In progress", closing_review: "Submitted", closed: "Reviewed", handover_review: "Opening review" };
export async function CashierShiftsView({ supabase, actor, date, defaultDate }: { supabase: Client; actor: Actor; date?: string; defaultDate?: string }) {
  const shiftQuery = supabase.from("device_shifts").select("id,device_id,business_date,period,status").eq("cashier_id", actor.id).order("business_date", { ascending: false }).limit(30);
  if (date) shiftQuery.eq("business_date", date);
  const [shiftResult, assignmentResult, typesResult, devicesResult, allocationsResult, reportsResult, companyResult] = await Promise.all([
    shiftQuery,
    supabase.from("device_shift_assignments").select("id,device_id,period").eq("cashier_id", actor.id),
    supabase.from("balance_types").select("id,name,active").order("name"),
    supabase.from("devices").select("id,name"),
    supabase.from("allocations_app").select("id,device_shift_id,balance_type_id,amount,created_at,sent_at").eq("cashier_id", actor.id).order("created_at", { ascending: false }).limit(500),
    supabase.from("device_shift_reports").select("id,shift_id").eq("submitted_by", actor.id),
    supabase.from("companies").select("timezone").eq("id", actor.company_id).single(),
  ]);
  const missingShiftSchema = [shiftResult.error, assignmentResult.error, allocationsResult.error, reportsResult.error, devicesResult.error].some((error) => error && ["42P01", "42703", "PGRST204", "PGRST205"].includes(error.code));
  if (missingShiftSchema) return <Card title="Your shifts"><Empty text="Device shifts are not available yet. Ask your administrator to finish the database setup." /></Card>;
  if (shiftResult.error) throw shiftResult.error;
  if (assignmentResult.error) throw assignmentResult.error;
  if (allocationsResult.error) throw allocationsResult.error;
  if (reportsResult.error) throw reportsResult.error;
  if (typesResult.error) throw typesResult.error;
  if (companyResult.error) throw companyResult.error;
  if (devicesResult.error) throw devicesResult.error;
  const shifts = (shiftResult.data ?? []) as Shift[];
  const assignments = (assignmentResult.data ?? []) as Assignment[];
  const types = (typesResult.data ?? []) as BalanceType[];
  const devices = (devicesResult.data ?? []) as { id: string; name: string }[];
  const selectedDate = date ?? defaultDate ?? businessToday(companyResult.data.timezone);
  const availableAssignments = assignments.filter((assignment) => !shifts.some((shift) => shift.business_date === selectedDate && shift.device_id === assignment.device_id && shift.period === assignment.period));
  const allocations = (allocationsResult.data ?? []) as { id: string; device_shift_id: string | null; balance_type_id: string; amount: string; created_at: string; sent_at: string | null }[];
  const reports = (reportsResult.data ?? []) as { id: string; shift_id: string }[];
  const events = await transferEvents(supabase, [], allocations.map((item) => item.id));
  const [senderResult, ackResult] = await Promise.all([supabase.rpc("my_allocation_senders"), supabase.from("acknowledgements").select("allocation_id,status").eq("cashier_id", actor.id)]);
  if (senderResult.error) throw senderResult.error;
  if (ackResult.error) throw ackResult.error;
  const senders = (senderResult.data ?? []) as { allocation_id: string; sender_name: string }[];
  const acknowledgements = (ackResult.data ?? []) as { allocation_id: string; status: string }[];

  const correctionsResult = allocations.length ? await supabase.from("corrections_app").select("target_id,corrected_amount").in("target_id", allocations.map((entry) => entry.id)).order("created_at", { ascending: false }).order("id", { ascending: false }) : { data: [], error: null };
  if (correctionsResult.error) throw correctionsResult.error;
  const corrections = (correctionsResult.data ?? []) as { target_id: string; corrected_amount: string }[];
  const balancesResult = shifts.length ? await supabase.from("device_shift_balances_app").select("shift_id,balance_type_id,opening_amount,actual_closing").in("shift_id", shifts.map((item) => item.id)) : { data: [], error: null };
  if (balancesResult.error) throw balancesResult.error;
  const savedBalances = (balancesResult.data ?? []) as { shift_id: string; balance_type_id: string; opening_amount: string; actual_closing: string | null }[];
  const reportLinesResult = reports.length ? await supabase.from("device_shift_report_lines_app").select("id,report_id,label,amount").in("report_id", reports.map((entry) => entry.id)) : { data: [], error: null };
  if (reportLinesResult.error) throw reportLinesResult.error;
  const reportLines = (reportLinesResult.data ?? []) as { id: string; report_id: string; label: string; amount: string }[];
  const reportCorrectionsResult = reportLines.length ? await supabase.from("device_report_corrections_app").select("line_id,corrected_amount").in("line_id", reportLines.map((entry) => entry.id)).order("created_at", { ascending: false }).order("id", { ascending: false }) : { data: [], error: null };
  if (reportCorrectionsResult.error) throw reportCorrectionsResult.error;
  const reportCorrections = (reportCorrectionsResult.data ?? []) as { line_id: string; corrected_amount: string }[];
  const handovers = await Promise.all(shifts.filter((shift) => shift.status === "assigned").map(async (shift) => ({ id: shift.id, result: await supabase.rpc("device_handover", { p_shift: shift.id }) })));
  for (const handover of handovers) if (handover.result.error) throw handover.result.error;
  return <div className="grid">
    <form action="/dashboard" className="date-filter span12"><input type="hidden" name="tab" value="shifts" /><label htmlFor="cashier-shift-date">View shifts for date</label><span className="date-action"><input id="cashier-shift-date" name="date" type="date" defaultValue={selectedDate} required /><button className="btn secondary small">View</button></span>{date && <Link href="/dashboard?tab=shifts&date=all">Recent shifts</Link>}</form>
    {shifts.length ? shifts.map((shift) => {
    const handoverResult = handovers.find((entry) => entry.id === shift.id)?.result;
    const handover = handoverResult?.data as { balance_type_id: string; previous_closing: string | null }[] | undefined;
    const hasReport = reports.some((report) => report.shift_id === shift.id);
    const activeTypes = types.filter((type) => type.active);
    const closingTypes = types.filter((type) => savedBalances.some((entry) => entry.shift_id === shift.id && entry.balance_type_id === type.id));
    const returnTo = `/dashboard?tab=shifts&date=${shift.business_date}`;
    const lines = savedBalances.filter((entry) => entry.shift_id === shift.id).map((entry) => ({
      id: entry.balance_type_id,
      name: types.find((type) => type.id === entry.balance_type_id)?.name ?? "Balance",
      opening: entry.opening_amount,
      transferred: formatSignedCents(allocations.filter((allocation) => allocation.device_shift_id === shift.id && allocation.balance_type_id === entry.balance_type_id).reduce((sum, allocation) => sum + cents(corrections.find((item) => item.target_id === allocation.id)?.corrected_amount ?? allocation.amount), BigInt(0))).replaceAll(",", ""),
    }));
    const transfers = allocations.filter((entry) => entry.device_shift_id === shift.id).length ? allocations.filter((entry) => entry.device_shift_id === shift.id).map((entry) => {
        const response = transferState(events.events, events.reviews, "allocation", entry.id);
        const legacy = acknowledgements.find((item) => item.allocation_id === entry.id);
        const sent = corrections.find((item) => item.target_id === entry.id)?.corrected_amount ?? entry.amount;
        const typeName = types.find((type) => type.id === entry.balance_type_id)?.name ?? "Balance";
        const sender = senders.find((item) => item.allocation_id === entry.id)?.sender_name ?? "the confirmer";
        const status = legacy ? legacy.status === "received" ? "Confirmed (previous record)" : "Problem in previous record" : response.status;
        const timeIssue = transferTimeIssue(entry.sent_at, response.event?.status === "confirmed" ? response.event.created_at : null);
        return <div className="shift-transfer-row" key={entry.id}><div><strong>{typeName} {formatAmount(sent)}</strong><p className="tiny">From {sender} · {displayTime(entry.sent_at ?? entry.created_at, companyResult.data.timezone)}</p></div><Badge tone={status.startsWith("Confirmed") ? "good" : status.includes("Problem") ? "bad" : "warn"}>{status}</Badge>
          {timeIssue && <details><summary>Check transfer time</summary><p className="form-warning">{timeIssue}</p></details>}
          {response.event?.status === "disputed" && !response.review && <p className="form-warning">Problem reported: {response.event.reason}</p>}
          {response.review && <p className="tiny">Admin review: {response.review.note}</p>}
          {!legacy && status === "Awaiting your confirmation" && <TransferResponse id={entry.id} kind="allocation" amount={sent} typeName={typeName} sender={sender} returnTo={returnTo} />}
        </div>;
      }) : <p className="tiny">No transfers yet.</p>;
    const opening = shift.status === "assigned"
      ? <DeviceShiftOpening shiftId={shift.id} types={activeTypes} previous={handover ?? []} returnTo={returnTo} />
      : <>{lines.map((line) => <div className="shift-balance-row" key={line.id}><span>{line.name}</span><strong>{formatAmount(line.opening)}</strong></div>)}{!lines.length && <p className="tiny">Opening balances have not been entered.</p>}</>;
    const report = hasReport ? <div className="shift-report-summary"><h3>Amount deducted</h3>{reportLines.filter((line) => line.report_id === reports.find((item) => item.shift_id === shift.id)?.id).map((line) => <div className="shift-balance-row" key={line.id}><span>{line.label}</span><strong>{formatAmount(reportCorrections.find((correction) => correction.line_id === line.id)?.corrected_amount ?? line.amount)}</strong></div>)}</div> : null;
    const money = <div className="guided-form"><div className="shift-transfer-list"><h3>Transfers sent to you</h3>{transfers}</div>{report}{!hasReport && <p className="tiny">No shift report submitted yet.</p>}</div>;
    const closing = shift.status === "open" && hasReport
      ? <ConfirmForm action={closeDeviceShift} message="Submit your closing balances to the admin?" className="guided-form"><input type="hidden" name="shift_id" value={shift.id} /><input type="hidden" name="return_to" value={returnTo} /><p className="tiny">Add closing balances to finish this earlier report.</p>{closingTypes.map((type) => <div key={type.id}><input type="hidden" name="type_id" value={type.id} /><Field label={`${type.name} closing`} name="line_amount" required placeholder="0" /></div>)}<SubmitButton pendingLabel="Submitting shift…" disabled={!closingTypes.length}>Submit shift</SubmitButton></ConfirmForm>
      : shift.status === "closing_review" || shift.status === "closed"
        ? <>{savedBalances.filter((entry) => entry.shift_id === shift.id).map((entry) => <div className="shift-balance-row" key={entry.balance_type_id}><span>{types.find((type) => type.id === entry.balance_type_id)?.name ?? "Balance"}</span><strong>{entry.actual_closing === null ? "-" : formatAmount(entry.actual_closing)}</strong></div>)}<p className="tiny">{shift.status === "closed" ? "Reviewed by admin." : "Waiting for admin review."}</p></>
        : <p className="tiny">{shift.status === "handover_review" ? "Waiting for admin review." : "Save opening balances, then enter money received and closing balances."}</p>;
    return <Card key={shift.id} title={`${devices.find((device) => device.id === shift.device_id)?.name ?? "Device"} · ${shift.business_date} · ${shift.period}`} action={<Badge tone="neutral">{shiftStatus[shift.status] ?? shift.status.replaceAll("_", " ")}</Badge>}>
      {shift.status === "open" && !hasReport
        ? <ShiftReportForm shiftId={shift.id} lines={lines} returnTo={returnTo} />
        : <CashierShiftTabs opening={opening} money={money} closing={closing} initialTab={shift.status === "assigned" ? "opening" : shift.status === "open" ? "closing" : "money"} />}
    </Card>;
  }) : !availableAssignments.length && <Card title="Your shifts"><Empty text={date ? `No device shift found for ${date}. Choose another date or ask your admin to check the assignment.` : "No device shifts assigned to you yet. Ask your admin to assign one in Shifts."} /></Card>}
    {availableAssignments.map((assignment) => <Card key={assignment.id} title={`${devices.find((device) => device.id === assignment.device_id)?.name ?? "Device"} · ${assignment.period} shift`}>
      <p className="tiny">No {assignment.period} record exists for {selectedDate}. Start one only if you worked that shift.</p>
      <form action={prepareDeviceShift}><input type="hidden" name="assignment_id" value={assignment.id} /><input type="hidden" name="business_date" value={selectedDate} /><input type="hidden" name="return_to" value={`/dashboard?tab=shifts&date=${selectedDate}`} /><SubmitButton pendingLabel="Starting shift…">Start {assignment.period} shift for {selectedDate}</SubmitButton></form>
    </Card>)}
  </div>;
}
