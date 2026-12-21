import { RecordDrawer, RecordRow } from "@/components/record-drawer";
import Link from "next/link";
import { closeDeviceShift } from "@/app/actions";
import { DeviceShiftOpening } from "@/components/device-shift-opening";
import { ShiftReportForm, type BalanceLine } from "@/components/shift-report-form";
import { ConfirmForm } from "@/components/confirm-form";
import { SubmitButton } from "@/components/submit-button";
import { Badge, Card, Empty, Field } from "@/components/ui";
import { formatAmount } from "@/lib/amount-format";
import { displayDate } from "@/lib/format";
import { cents } from "@/lib/money.mjs";
import { formatSignedCents } from "@/lib/reconciliation.mjs";
import { transferEvents, transferState, isCreditedTransfer } from "@/lib/transfer-state";
import type { Actor } from "@/lib/auth";
import type { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;
type Shift = { id: string; device_id: string; business_date: string; period: string; status: string };
const labels: Record<string, string> = { assigned: "Opening needed", open: "In progress", closing_review: "Awaiting review", closed: "Reviewed", handover_review: "Opening review" };

export async function CashierHistoryView({ supabase, actor, date, record }: { supabase: Client; actor: Actor; date?: string; record?: string }) {
  const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ? date! : "";
  const query = supabase.from("device_shifts").select("id,device_id,business_date,period,status").eq("cashier_id", actor.id).order("business_date", { ascending: false }).limit(100);
  if (selectedDate) query.eq("business_date", selectedDate);
  const [shiftResult, deviceResult, typeResult, dailyResult] = await Promise.all([
    query,
    supabase.from("devices").select("id,name").eq("company_id", actor.company_id),
    supabase.from("balance_types").select("id,name,active").eq("company_id", actor.company_id).order("name"),
    selectedDate ? supabase.from("daily_reports").select("id,business_date,period,submitted_at,notes").eq("cashier_id", actor.id).eq("business_date", selectedDate).order("submitted_at", { ascending: false }) : supabase.from("daily_reports").select("id,business_date,period,submitted_at,notes").eq("cashier_id", actor.id).order("submitted_at", { ascending: false }).limit(100),
  ]);
  for (const result of [shiftResult, deviceResult, typeResult, dailyResult]) if (result.error) throw result.error;
  const shifts = (shiftResult.data ?? []) as Shift[];
  const devices = (deviceResult.data ?? []) as { id: string; name: string }[];
  const types = (typeResult.data ?? []) as { id: string; name: string; active: boolean }[];
  const dailyReports = (dailyResult.data ?? []) as { id: string; business_date: string; period: string; notes: string | null; submitted_at: string }[];
  const dailyReport = dailyReports.find(item => item.id === record);
  let selected = /^[0-9a-f-]{36}$/i.test(record ?? "") ? shifts.find((shift) => shift.id === record) : undefined;
  if (!selected && !dailyReport && /^[0-9a-f-]{36}$/i.test(record ?? "")) {
    const selectedResult = await supabase.from("device_shifts").select("id,device_id,business_date,period,status").eq("id", record!).eq("cashier_id", actor.id).maybeSingle();
    if (selectedResult.error) throw selectedResult.error;
    selected = selectedResult.data as Shift | undefined;
  }
  const detailUrl = (shift: Shift) => `/dashboard/history?${selectedDate ? `date=${selectedDate}&` : ""}record=${shift.id}`;
  const backUrl = `/dashboard/history${selectedDate ? `?date=${selectedDate}` : ""}`;

  let detail = null;
  if (selected) {
    const [balanceResult, handoverResult, allocationResult, reportResult] = await Promise.all([
      supabase.from("device_shift_balances_app").select("balance_type_id,opening_amount,actual_closing,closing_review_note,closing_reviewed_at").eq("shift_id", selected.id),
      supabase.rpc("device_handover", { p_shift: selected.id }),
      supabase.from("allocations_app").select("id,balance_type_id,amount").eq("device_shift_id", selected.id).eq("cashier_id", actor.id),
      supabase.from("device_shift_reports").select("id,notes,submitted_at").eq("shift_id", selected.id).maybeSingle(),
    ]);
    for (const result of [balanceResult, handoverResult, allocationResult, reportResult]) if (result.error) throw result.error;
    const balances = (balanceResult.data ?? []) as { balance_type_id: string; opening_amount: string; actual_closing: string | null; closing_review_note: string; closing_reviewed_at: string | null }[];
    const prior = (handoverResult.data ?? []) as { balance_type_id: string; previous_closing: string | null }[];
    const allocations = (allocationResult.data ?? []) as { id: string; balance_type_id: string; amount: string }[];
    const report = reportResult.data as { id: string; notes: string; submitted_at: string } | null;
    const [ackResult, correctionResult, linesResult] = await Promise.all([
      allocations.length ? supabase.from("acknowledgements").select("allocation_id,status").in("allocation_id", allocations.map((item) => item.id)) : Promise.resolve({ data: [], error: null }),
      allocations.length ? supabase.from("corrections_app").select("target_id,corrected_amount").in("target_id", allocations.map((item) => item.id)).order("created_at", { ascending: false }).order("id", { ascending: false }) : Promise.resolve({ data: [], error: null }),
      report ? supabase.from("device_shift_report_lines_app").select("id,label,amount").eq("report_id", report.id) : Promise.resolve({ data: [], error: null }),
    ]);
    for (const result of [ackResult, correctionResult, linesResult]) if (result.error) throw result.error;
    const acknowledgements = (ackResult.data ?? []) as { allocation_id: string; status: string }[];
    const corrections = (correctionResult.data ?? []) as { target_id: string; corrected_amount: string }[];
    const lines = (linesResult.data ?? []) as { id: string; label: string; amount: string }[];
    const reportCorrectionResult = lines.length ? await supabase.from("device_report_corrections_app").select("line_id,corrected_amount").in("line_id", lines.map((line) => line.id)).order("created_at", { ascending: false }).order("id", { ascending: false }) : { data: [], error: null };
    if (reportCorrectionResult.error) throw reportCorrectionResult.error;
    const reportCorrections = (reportCorrectionResult.data ?? []) as { line_id: string; corrected_amount: string }[];
    const events = await transferEvents(supabase, [], allocations.map((item) => item.id));
    const allocationStatus = (item: { id: string }) => { const legacy = acknowledgements.find((ack) => ack.allocation_id === item.id); return legacy ? legacy.status === "received" ? "Confirmed" : "Problem reported" : transferState(events.events, events.reviews, "allocation", item.id).status; };
    const reportBalances: BalanceLine[] = balances.map((balance) => ({ id: balance.balance_type_id, name: types.find((type) => type.id === balance.balance_type_id)?.name ?? "Balance", opening: balance.opening_amount, transferred: formatSignedCents(allocations.filter((item) => item.balance_type_id === balance.balance_type_id && isCreditedTransfer(allocationStatus(item))).reduce((total, item) => total + cents(corrections.find((correction) => correction.target_id === item.id)?.corrected_amount ?? item.amount), BigInt(0))).replaceAll(",", "") }));
    const returnTo = detailUrl(selected);
    detail = <Card title={`${devices.find((device) => device.id === selected.device_id)?.name ?? "Device"} · ${displayDate(selected.business_date)} · ${selected.period === "morning" ? "Morning" : "Night"}`} action={<Badge tone="neutral">{labels[selected.status] ?? selected.status}</Badge>}>

      <div className="cashier-detail-grid">
        <section><h3>Shift balance handover</h3>{types.filter((type) => balances.some((entry) => entry.balance_type_id === type.id) || prior.some((entry) => entry.balance_type_id === type.id)).map((type) => { const before = prior.find((entry) => entry.balance_type_id === type.id)?.previous_closing ?? null; const opening = balances.find((entry) => entry.balance_type_id === type.id)?.opening_amount ?? null; const mismatch = before !== null && opening !== null && cents(before) !== cents(opening); return <div className={`cashier-detail-row${mismatch ? " mismatch" : ""}`} key={type.id}><strong>{type.name}</strong><span>Previous shift closing balance: {before === null ? "Not recorded" : formatAmount(before)}<br />Current shift opening balance: {opening === null ? "Not entered" : formatAmount(opening)}{mismatch && <small>Difference</small>}</span></div>; })}</section>
        <section><h3>Transfers</h3>{allocations.length ? allocations.map((item) => { const legacy = acknowledgements.find((ack) => ack.allocation_id === item.id); const status = legacy ? legacy.status === "received" ? "Confirmed" : "Problem reported" : transferState(events.events, events.reviews, "allocation", item.id).status; return <div className="cashier-detail-row" key={item.id}><span>{types.find((type) => type.id === item.balance_type_id)?.name ?? "Balance"} · {status}</span><strong>{formatAmount(corrections.find((correction) => correction.target_id === item.id)?.corrected_amount ?? item.amount)}</strong></div>; }) : <p className="tiny">No transfers recorded.</p>}</section>
        <section><h3>Amount deducted</h3>{lines.length ? lines.map((line) => <div className="cashier-detail-row" key={line.id}><span>{line.label}</span><strong>{formatAmount(reportCorrections.find((correction) => correction.line_id === line.id)?.corrected_amount ?? line.amount)}</strong></div>) : <p className="tiny">No report submitted yet.</p>}</section>
        <section><h3>Closing balances</h3>{balances.length ? balances.map((balance) => <div className="cashier-detail-row" key={balance.balance_type_id}><span>{types.find((type) => type.id === balance.balance_type_id)?.name ?? "Balance"}{balance.closing_reviewed_at && balance.closing_review_note && <><br /><small>Review note: {balance.closing_review_note}</small></>}</span><strong>{balance.actual_closing === null ? "Not entered" : formatAmount(balance.actual_closing)}</strong></div>) : <p className="tiny">No closing balances yet.</p>}</section>
      </div>
      {selected.status === "assigned" && <div className="cashier-detail-action"><h3>Enter opening balances</h3><DeviceShiftOpening shiftId={selected.id} types={types.filter((type) => type.active)} previous={prior} returnTo={returnTo} /></div>}
      {selected.status === "open" && !report && <div className="cashier-detail-action"><ShiftReportForm shiftId={selected.id} lines={reportBalances} returnTo={returnTo} /></div>}
      {selected.status === "open" && report && <ConfirmForm action={closeDeviceShift} message="Submit closing balances for review?" className="cashier-close-form"><input type="hidden" name="shift_id" value={selected.id} /><input type="hidden" name="return_to" value={returnTo} /><h3>Finish closing balances</h3><div className="shift-entry-grid">{reportBalances.map((line) => <div key={line.id}><input type="hidden" name="type_id" value={line.id} /><Field label={`${line.name} closing balance`} name="line_amount" required /></div>)}</div><SubmitButton pendingLabel="Submitting closing…">Submit closing for review</SubmitButton></ConfirmForm>}
    </Card>;
  }

  if (dailyReport) {
    const { data, error } = await supabase.from("report_lines_app").select("id,balance_type_id,amount").eq("report_id", dailyReport.id);
    if (error) throw error;
    const lines = (data ?? []) as { id: string; balance_type_id: string; amount: string }[];
    const changes = lines.length ? await supabase.from("corrections_app").select("target_id,corrected_amount").eq("target_kind", "report_line").in("target_id", lines.map(line => line.id)).order("created_at", {ascending:false}).order("id", {ascending:false}) : {data: [],error:null};
    if (changes.error) throw changes.error;
    detail = <Card title={displayDate(dailyReport.business_date) + " · " + dailyReport.period}>
      {lines.map(line => <div className="cashier-detail-row" key={line.id}>
        <span>{types.find(type => type.id === line.balance_type_id)?.name ?? "Balance"}</span>
        <strong>{formatAmount(changes.data?.find(change => change.target_id === line.id)?.corrected_amount ?? line.amount)}</strong>
      </div>)}
      {dailyReport.notes && <p className="report-drawer-notes">{dailyReport.notes}</p>}
      <Link className="open-link" href={"/dashboard?tab=reports&date=" + dailyReport.business_date}>Open reports and corrections</Link>
    </Card>;
  }

  return <div className="cashier-history">
    <div className="cashier-history-head"><div><h1>Shift history</h1><p>Find an earlier shift and open it for full details.</p></div><Link href="/dashboard">My shift →</Link></div>
    {detail && <RecordDrawer title={dailyReport ? "Daily report" : "Shift details"} backHref={backUrl}>{detail}</RecordDrawer>}
    <section className="card"><h2>Device shifts</h2>
      {shifts.length ? <div className="cashier-history-table"><div className="cashier-history-header"><span>Date</span><span>Device</span><span>Shift</span><span>Status</span><span></span></div>{shifts.map((shift) => <RecordRow as="div" className="cashier-history-row" key={shift.id}><span>{displayDate(shift.business_date)}</span><strong>{devices.find((device) => device.id === shift.device_id)?.name ?? "Device"}</strong><span>{shift.period === "morning" ? "Morning" : "Night"}</span><span>{labels[shift.status] ?? shift.status}</span><Link className="record-trigger" aria-haspopup="dialog" scroll={false} href={detailUrl(shift)}>View details</Link></RecordRow>)}</div> : <Empty text={selectedDate ? "No device shifts recorded on this date." : "No device shifts recorded yet."} />}
    </section>
    {dailyReports.length > 0 && <section className="card"><h2>Earlier daily reports</h2><p className="tiny">These reports were submitted outside the device shift flow.</p><div className="cashier-history-table">{dailyReports.map((report) => <RecordRow as="div" className="cashier-history-row" key={report.id}><span>{displayDate(report.business_date)}</span><strong>{report.period === "daily" ? "Daily" : report.period === "morning" ? "Morning" : "Night"}</strong><span>Report</span><span>Submitted</span><Link className="record-trigger" aria-haspopup="dialog" scroll={false} href={backUrl + (selectedDate ? "&" : "?") + "record=" + report.id}>View report</Link></RecordRow>)}</div></section>}
  </div>;
}
