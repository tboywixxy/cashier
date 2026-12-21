import { RecordButton, RecordDrawer, RecordRow } from "@/components/record-drawer";
import Link from "next/link";
import { DashboardTabs } from "@/components/dashboard-tabs";
import { createDevice, correctDeviceReportLine } from "@/app/actions";
import { DeviceShiftAssignment } from "@/components/device-shift-assignment";
import { SubmitButton } from "@/components/submit-button";
import { Badge, Card, Empty, Field } from "@/components/ui";
import { ConfirmForm } from "@/components/confirm-form";
import { businessToday, displayTime } from "@/lib/format";
import type { Actor } from "@/lib/auth";
import type { Company } from "./views";
import { createClient } from "@/lib/supabase/server";
import { formatAmount } from "@/lib/amount-format";
import { cents } from "@/lib/money.mjs";
import { calculatedClosing, formatSignedCents } from "@/lib/reconciliation.mjs";
import { transferEvents, transferState, isCreditedTransfer } from "@/lib/transfer-state";
import { ShiftReviewForm, type ShiftReviewRow } from "@/components/shift-review-form";
import { reviewBlockReason } from "@/lib/shift-review-readiness.mjs";

type Client = Awaited<ReturnType<typeof createClient>>;
type Device = { id: string; name: string; active: boolean };
type Shift = { id: string; device_id: string; cashier_id: string; business_date: string; period: string; status: string; previous_shift_id: string | null; sequence_reason: string };
type Assignment = { id: string; device_id: string; cashier_id: string; period: string };
type Balance = { shift_id: string; balance_type_id: string; previous_closing: string | null; opening_amount: string; opening_reason: string; closing_reason: string; expected_closing: string | null; actual_closing: string | null; opening_review_note: string; opening_reviewed_at: string | null; closing_review_note: string; closing_reviewed_at: string | null };
type Type = { id: string; name: string };
type Staff = { id: string; full_name: string; role: string; active: boolean };
export async function ShiftsView({ supabase, actor, company, date, shift, device, tab, record }: { supabase: Client; actor: Actor; company: Company; date?: string; shift?: string; device?: string; tab?: string; record?: string }) {
  const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ? date! : businessToday(company.timezone);
  const period = shift === "night" ? "night" : "morning";
  const loadHistory = async () => {
    if (!device || !/^[0-9a-f-]{36}$/i.test(device)) return { data: [], error: null };
    const all: Shift[] = [];
    for (let offset = 0; ; offset += 1000) {
      const result = await supabase.from("device_shifts").select("id,device_id,cashier_id,business_date,period,status").eq("company_id", actor.company_id).eq("device_id", device).in("status", ["closing_review", "handover_review", "closed"]).order("business_date", { ascending: false }).order("id").range(offset, offset + 999);
      if (result.error) return { data: [], error: result.error };
      all.push(...(result.data as Shift[]));
      if (result.data.length < 1000) return { data: all, error: null };
    }
  };
  const selectedRecord = (tab === "pending" || tab === "reviewed") && /^[0-9a-f-]{36}$/i.test(record ?? "") ? record : undefined;
  const selectedShiftQuery = supabase.from("device_shifts").select("id,device_id,cashier_id,business_date,period,status,previous_shift_id,sequence_reason").eq("company_id", actor.company_id);
  const [deviceResult, shiftResult, assignmentResult, typeResult, staffResult, historyResult, reviewCapability] = await Promise.all([
    supabase.from("devices").select("id,name,active").eq("company_id", actor.company_id).order("name"),
    selectedRecord ? selectedShiftQuery.eq("id", selectedRecord) : selectedShiftQuery.eq("business_date", selectedDate).eq("period", period),
    supabase.from("device_shift_assignments").select("id,device_id,cashier_id,period").eq("company_id", actor.company_id),
    supabase.from("balance_types").select("id,name").eq("company_id", actor.company_id).order("name"),
    supabase.from("profiles").select("id,full_name,role,active").eq("company_id", actor.company_id).order("full_name"),
    loadHistory(),
    supabase.rpc("shift_review_capability_v3"),
  ]);
  if (shiftResult.error?.code === "42703" && /previous_shift_id|sequence_reason/.test(shiftResult.error.message))
      return <div className="grid"><Card title="Device shifts"><Empty text="Device shifts exist, but the linked-shifts database update has not been applied. Apply migration 202612160007_link_device_shifts.sql to enable adding and assigning shifts." /></Card></div>;
  if (assignmentResult.error && ["42P01", "42703", "PGRST204", "PGRST205"].includes(assignmentResult.error.code))
    return <div className="grid"><Card title="Device shifts"><Empty text="Standing shift assignments need migration 202612160010_standing_device_shift_assignments.sql. Apply the database migrations in filename order." /></Card></div>;
  const missingShiftSchema = [deviceResult.error, shiftResult.error].some((error) => error && ["42P01", "42703", "PGRST204", "PGRST205"].includes(error.code));
  if (missingShiftSchema) return <div className="grid"><Card title="Device shifts"><Empty text="Shift setup is unavailable because the database setup is incomplete. An administrator needs to review and apply the missing migrations in filename order." /></Card></div>;
  if (deviceResult.error) throw deviceResult.error;
  if (shiftResult.error) throw shiftResult.error;
  if (assignmentResult.error) throw assignmentResult.error;
  if (typeResult.error) throw typeResult.error;
  if (staffResult.error) throw staffResult.error;
  if (historyResult.error) throw historyResult.error;
  const devices = (deviceResult.data ?? []) as Device[];
  const selectedDevice = devices.find((item) => item.id === device);
  const shifts = ((shiftResult.data ?? []) as Shift[]).filter((item) => item.device_id === selectedDevice?.id);
  const assignments = (assignmentResult.data ?? []) as Assignment[];
  const types = (typeResult.data ?? []) as Type[];
  const staff = (staffResult.data ?? []) as Staff[];
  const history = (historyResult.data ?? []) as Shift[];
  const deviceHistory = history.filter((item) => item.device_id === selectedDevice?.id);
  const pending = deviceHistory.filter((item) => item.status !== "closed");
  const reviewed = deviceHistory.filter((item) => item.status === "closed");
  const activeTab = tab === "pending" || tab === "reviewed" ? tab : "shift";
  const listHref = `/dashboard/shifts?device=${selectedDevice?.id ?? ""}&tab=${activeTab}`;
  const shiftHref = `/dashboard/shifts?device=${selectedDevice?.id ?? ""}&tab=shift&date=${selectedDate}&shift=${period}`;
  const returnTo = selectedRecord ? listHref : shiftHref;
  const visibleHistory = activeTab === "pending" ? pending : reviewed;
  const detailShift = selectedRecord && visibleHistory.some((item) => item.id === selectedRecord) ? shifts.find((item) => item.id === selectedRecord) : undefined;
  const [balanceResult, allocationResult, reportResult, exclusionResult] = shifts.length ? await Promise.all([
    supabase.from("device_shift_balances_app").select("shift_id,balance_type_id,previous_closing,opening_amount,opening_reason,expected_closing,actual_closing,closing_reason,opening_review_note,opening_reviewed_at,closing_review_note,closing_reviewed_at").in("shift_id", shifts.map((item) => item.id)),
    supabase.from("allocations_app").select("id,device_shift_id,balance_type_id,amount").in("device_shift_id", shifts.map((item) => item.id)),
    supabase.from("device_shift_reports").select("id,shift_id,notes").in("shift_id", shifts.map((item) => item.id)),
    supabase.rpc("shift_exclusion_status", { p_shifts: shifts.map((item) => item.id) }),
  ]) : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }, { data: [], error: null }];
  if (balanceResult.error) throw balanceResult.error;
  const balances = (balanceResult.data ?? []) as Balance[];
  if (allocationResult.error) throw allocationResult.error;
  if (reportResult.error) throw reportResult.error;
  const allocations = (allocationResult.data ?? []) as { id: string; device_shift_id: string; balance_type_id: string; amount: string }[];
  const exclusionStatuses = (exclusionResult.data ?? []) as { shift_id: string; has_exclusions: boolean }[];
  const reports = (reportResult.data ?? []) as { id: string; shift_id: string; notes: string }[];
  const lineResult = reports.length ? await supabase.from("device_shift_report_lines_app").select("id,report_id,label,amount").in("report_id", reports.map((item) => item.id)) : { data: [], error: null };
  if (lineResult.error) throw lineResult.error;
  const lines = (lineResult.data ?? []) as { id: string; report_id: string; label: string; amount: string }[];
  const ids = [...allocations, ...lines].map((item) => item.id);
  const [lineTypesResult, acknowledgementResult, transferData, reportCorrectionsResult, correctionResult] = await Promise.all([
    lines.length ? supabase.from("device_shift_report_lines").select("id,balance_type_id").in("id", lines.map((line) => line.id)) : Promise.resolve({ data: [], error: null }),
    allocations.length ? supabase.from("acknowledgements").select("allocation_id,status").in("allocation_id", allocations.map((allocation) => allocation.id)) : Promise.resolve({ data: [], error: null }),
    transferEvents(supabase, [], allocations.map((allocation) => allocation.id)),
    lines.length ? supabase.from("device_report_corrections_app").select("line_id,corrected_amount,reason,author_id,created_at").in("line_id", lines.map((item) => item.id)).order("created_at", { ascending: false }).order("id", { ascending: false }) : Promise.resolve({ data: [], error: null }),
    ids.length ? supabase.from("corrections_app").select("target_id,corrected_amount").in("target_id", ids).order("created_at", { ascending: false }).order("id", { ascending: false }) : Promise.resolve({ data: [], error: null }),
  ]);
  if (lineTypesResult.error) throw lineTypesResult.error;
  if (acknowledgementResult.error) throw acknowledgementResult.error;
  const lineTypes = (lineTypesResult.data ?? []) as { id: string; balance_type_id: string | null }[];
  const acknowledgements = (acknowledgementResult.data ?? []) as { allocation_id: string; status: string }[];
  if (reportCorrectionsResult.error) throw reportCorrectionsResult.error;
  const reportCorrections = (reportCorrectionsResult.data ?? []) as { line_id: string; corrected_amount: string; reason: string; author_id: string; created_at: string }[];

  if (correctionResult.error) throw correctionResult.error;
  const corrections = (correctionResult.data ?? []) as { target_id: string; corrected_amount: string }[];
  const effective = (entry: { id: string; amount: string }) => corrections.find((item) => item.target_id === entry.id)?.corrected_amount ?? entry.amount;

  const reconciliation = (shiftId: string) => balances.filter((balance) => balance.shift_id === shiftId).map((balance) => {
    const report = reports.find((entry) => entry.shift_id === shiftId);
    const line = lines.find((entry) => entry.report_id === report?.id && lineTypes.some((link) => link.id === entry.id && link.balance_type_id === balance.balance_type_id));
    const reported = line ? reportCorrections.find((correction) => correction.line_id === line.id)?.corrected_amount ?? line.amount : null;
    const received = allocations.filter((entry) => {
      if (entry.device_shift_id !== shiftId || entry.balance_type_id !== balance.balance_type_id) return false;
      const acknowledgement = acknowledgements.find((ack) => ack.allocation_id === entry.id);
      return acknowledgement ? acknowledgement.status === "received" : isCreditedTransfer(transferState(transferData.events, transferData.reviews, "allocation", entry.id).status);
    }).map(effective);
    const receivedTotal = received.reduce((sum, amount) => sum + cents(amount), BigInt(0));
    const expected = reported === null ? null : calculatedClosing(balance.opening_amount, received, [reported]);
    const difference = expected === null || balance.actual_closing === null ? null : cents(balance.actual_closing) - expected;
    return { balance, reported, receivedTotal, expected, difference };
  });

  const shiftSummary = <>{shifts.length ? shifts.map((item) => <Card key={item.id} title={`${item.business_date} · ${item.period === "morning" ? "Morning" : "Night"} shift`} description={`Cashier: ${staff.find((person) => person.id === item.cashier_id)?.full_name ?? "Unavailable"} · ${({ assigned: "Not started", open: "In progress", handover_review: "Opening review", closing_review: "Awaiting review", closed: "Reviewed" } as Record<string, string>)[item.status] ?? item.status}`}><div className="tablewrap"><table className="table"><thead><tr><th>Balance type</th><th>Opening</th><th>Closing</th></tr></thead><tbody>{balances.filter((balance) => balance.shift_id === item.id).map((balance) => <tr key={balance.balance_type_id}><td>{types.find((type) => type.id === balance.balance_type_id)?.name ?? "Balance"}</td><td>{formatAmount(balance.opening_amount)}</td><td>{balance.actual_closing === null ? "Not recorded" : formatAmount(balance.actual_closing)}</td></tr>)}</tbody></table></div></Card>) : <Card title="Shift details"><Empty text="No shift found for this device, date and period." /></Card>}</>;
  const reviewCards = <>{shifts.filter((item) => item.status === "handover_review" || item.status === "closing_review").map((item) => {
      const closingRows = reconciliation(item.id);
      const exclusionStatus = exclusionStatuses.find((status) => status.shift_id === item.id);
      const hasExclusions = exclusionStatus?.has_exclusions ?? false;
      const rows: ShiftReviewRow[] = item.status === "closing_review" ? closingRows.map(({ balance, reported, receivedTotal, expected, difference }) => ({
        id: balance.balance_type_id, name: types.find((type) => type.id === balance.balance_type_id)?.name ?? "Balance",
        expected: expected === null ? null : formatSignedCents(expected).replaceAll(",", ""), actual: balance.actual_closing,
        opening: balance.opening_amount, received: formatSignedCents(receivedTotal).replaceAll(",", ""), reported,
        difference: difference === null ? null : formatSignedCents(difference), needsNote: difference !== null && difference !== BigInt(0),
      })) : balances.filter((balance) => balance.shift_id === item.id).map((balance) => {
        const diff = balance.previous_closing === null ? null : cents(balance.opening_amount) - cents(balance.previous_closing);
        return { id: balance.balance_type_id, name: types.find((type) => type.id === balance.balance_type_id)?.name ?? "Balance", expected: balance.previous_closing, actual: balance.opening_amount, opening: balance.opening_amount, received: null, reported: null, difference: diff === null ? null : formatSignedCents(diff), needsNote: diff === null || diff !== BigInt(0) };
      });
      const blockedReason = reviewBlockReason({ capabilityReady: !reviewCapability.error && reviewCapability.data === true, exclusionStatusKnown: !exclusionResult.error && Boolean(exclusionStatus), isClosing: item.status === "closing_review", rows });
      return <Card key={item.id} title={`Review ${devices.find((device) => device.id === item.device_id)?.name ?? "device"} · ${item.business_date} ${item.period}`} description={`${staff.find((person) => person.id === item.cashier_id)?.full_name ?? "Cashier"} · ${item.status === "handover_review" ? "Compare the handover balances." : "Operational shift review, including all recorded transfers."}`}>
        {(exclusionResult.error || !exclusionStatus) && <p className="form-warning">Reconciliation exclusion status is unavailable. The figures below include all transfers and cannot be used as a clean reconciliation.</p>}
        {hasExclusions && <p className="form-warning">This shift includes an allocation excluded from reconciliation. The comparison below still includes it, and the recorded closing may also reflect it. Review the source records before reconciling real funds.</p>}
        {item.status === "handover_review" && <div className="tablewrap"><table className="table"><thead><tr><th>Balance type</th><th>Previous shift closing balance</th><th>Current shift opening balance</th><th>Difference</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id} className={row.needsNote ? "shift-review-difference" : undefined}><td>{row.name}</td><td>{row.expected === null ? "Unavailable" : formatAmount(row.expected)}</td><td>{formatAmount(row.actual)}</td><td>{row.difference ?? "Unavailable"}</td></tr>)}</tbody></table></div>}
        {item.status === "closing_review" && <><p className="tiny">Expected closing balance = opening + confirmed received - amount deducted. Difference = actual closing balance - expected. Older free-text reports cannot be matched automatically.</p><div className="tablewrap"><table className="table"><thead><tr><th>Balance type</th><th>Opening</th><th>Confirmed received</th><th>Amount deducted</th><th>Expected closing balance</th><th>Actual closing balance</th><th>Difference</th></tr></thead><tbody>{closingRows.map(({ balance, reported, receivedTotal, expected, difference }) => <tr key={balance.balance_type_id} className={difference === null || difference !== BigInt(0) ? "shift-review-difference" : undefined}><td><strong>{types.find((type) => type.id === balance.balance_type_id)?.name ?? "Balance"}</strong></td><td>{formatAmount(balance.opening_amount)}</td><td>{formatSignedCents(receivedTotal)}</td><td>{reported === null ? "Not linked" : formatAmount(reported)}</td><td>{expected === null ? "Unavailable" : formatSignedCents(expected)}</td><td>{balance.actual_closing === null ? "Not recorded" : formatAmount(balance.actual_closing)}</td><td>{difference === null ? <Badge tone="warn">Unavailable</Badge> : <Badge tone={difference === BigInt(0) ? "good" : "bad"}>{formatSignedCents(difference)}</Badge>}</td></tr>)}</tbody></table></div></>}
        {reports.find((report) => report.shift_id === item.id)?.notes && <p className="shift-cashier-note"><strong>Cashier submission note:</strong> {reports.find((report) => report.shift_id === item.id)?.notes}</p>}
        {balances.filter((balance) => balance.shift_id === item.id && (balance.opening_reason || balance.closing_reason)).map((balance) => <div className="shift-cashier-note" key={balance.balance_type_id}>
          <strong>{types.find((type) => type.id === balance.balance_type_id)?.name ?? "Balance"} · Cashier explanation</strong>
          {balance.opening_reason && <p>Opening: {balance.opening_reason}</p>}
          {balance.closing_reason && <p>Closing: {balance.closing_reason}</p>}
        </div>)}
        <ShiftReviewForm shiftId={item.id} returnTo={returnTo} rows={rows} blockedReason={blockedReason} hasExclusions={hasExclusions} />
      </Card>;
    })}</>;
  const reportCards = <>{reports.length > 0 && <Card title="Shift reports"><div className="tablewrap"><table className="table"><thead><tr><th>Device</th><th>Cashier</th><th>Amounts deducted</th></tr></thead><tbody>{reports.map((report) => { const shift = shifts.find((item) => item.id === report.shift_id); return <RecordRow key={report.id}><td>{devices.find((device) => device.id === shift?.device_id)?.name ?? "Device"}</td><td>{staff.find((person) => person.id === shift?.cashier_id)?.full_name ?? "?"}</td><td>{lines.filter((line) => line.report_id === report.id).map((line) => <div key={line.id}>{line.label}: {formatAmount(reportCorrections.find((correction) => correction.line_id === line.id)?.corrected_amount ?? line.amount)}
      </div>)}
      <RecordButton title={"Shift report · " + (devices.find(device => device.id === shift?.device_id)?.name ?? "Device")}>
        <p>{staff.find(person => person.id === shift?.cashier_id)?.full_name} · {shift?.business_date} · {shift?.period}</p>
        {report.notes && <p className="report-drawer-notes">{report.notes}</p>}
        {lines.filter(line => line.report_id === report.id).map(line => <section className="report-drawer-notes" key={line.id}>
        <h3>{line.label} · {formatAmount(reportCorrections.find(correction => correction.line_id === line.id)?.corrected_amount ?? line.amount)}</h3>
        <details><summary>Correction and history</summary>{reportCorrections.filter((correction) => correction.line_id === line.id).map((correction) => <p className="tiny" key={correction.created_at}>{formatAmount(correction.corrected_amount)} - {correction.reason} - {staff.find((person) => person.id === correction.author_id)?.full_name ?? "Admin"} - {displayTime(correction.created_at, company.timezone)}</p>)}
      {shift?.status === "closed" && <p className="form-warning">Correcting a reviewed report reopens the shift for review. The prior approval is kept in activity history.</p>}
      <ConfirmForm action={correctDeviceReportLine} message={shift?.status === "closed" ? "Record this correction and reopen the shift for review?" : "Record this correction?"} className="inline"><input type="hidden" name="return_to" value={returnTo} /><input type="hidden" name="line_id" value={line.id} /><Field label="Correct amount" name="amount" required /><Field label="Reason" name="reason" required /><SubmitButton className="btn secondary small" pendingLabel="Saving…">Save correction</SubmitButton></ConfirmForm></details></section>)}</RecordButton></td></RecordRow>; })}</tbody></table></div></Card>}</>;

  const drawerReports = reports.map((report) => {
    const reportShift = shifts.find((item) => item.id === report.shift_id);
    return <Card key={report.id} title="Shift report">
      {report.notes && <p className="shift-cashier-note"><strong>Cashier submission note:</strong> {report.notes}</p>}
      {lines.filter((line) => line.report_id === report.id).map((line) => <section className="report-drawer-notes" key={line.id}>
        <h3>{line.label} · {formatAmount(reportCorrections.find((correction) => correction.line_id === line.id)?.corrected_amount ?? line.amount)}</h3>
        <details><summary>Correction and history</summary>
          {reportCorrections.filter((correction) => correction.line_id === line.id).map((correction) => <p className="tiny" key={correction.created_at}>{formatAmount(correction.corrected_amount)} - {correction.reason} - {staff.find((person) => person.id === correction.author_id)?.full_name ?? "Admin"} - {displayTime(correction.created_at, company.timezone)}</p>)}
          {reportShift?.status === "closed" && <p className="form-warning">Correcting a reviewed report reopens the shift for review. The prior approval is kept in activity history.</p>}
          <ConfirmForm action={correctDeviceReportLine} message={reportShift?.status === "closed" ? "Record this correction and reopen the shift for review?" : "Record this correction?"} className="inline"><input type="hidden" name="return_to" value={returnTo} /><input type="hidden" name="line_id" value={line.id} /><Field label="Correct amount" name="amount" required /><Field label="Reason" name="reason" required /><SubmitButton className="btn secondary small" pendingLabel="Saving…">Save correction</SubmitButton></ConfirmForm>
        </details>
      </section>)}
    </Card>;
  });

  return <div className="grid">
    <div className="banner warn span12">Device shifts are being built. Do not use them for live records yet.</div>
    {!selectedDevice ? <>
      <div className="span12 shift-device-grid">{devices.map((item) => <Link className="shift-device-card" href={`/dashboard/shifts?device=${item.id}`} key={item.id}><span className="shift-device-icon" aria-hidden="true">▣</span><strong>{item.name}</strong><Badge tone={item.active ? "good" : "warn"}>{item.active ? "Active" : "Inactive"}</Badge><span>View shifts →</span></Link>)}</div>
      {!devices.length && <Card title="Devices"><Empty text="No devices added yet." /></Card>}
      <Card title="Add device"><form action={createDevice} className="device-add-form"><input type="hidden" name="return_to" value="/dashboard/shifts" /><label htmlFor="new-device-name">Device name</label><span className="date-action"><input id="new-device-name" name="name" type="text" required placeholder="Device 1" /><SubmitButton className="btn secondary" pendingLabel="Adding…">Add</SubmitButton></span></form></Card>
    </> : <>
      <div className="span12"><Link href="/dashboard/shifts">← All devices</Link><h2>{selectedDevice.name} <Badge tone={selectedDevice.active ? "good" : "warn"}>{selectedDevice.active ? "Active" : "Inactive"}</Badge></h2></div>
      <DashboardTabs label="Device shift sections" active={activeTab} items={[
        { key: "shift", label: "Shift", href: shiftHref },
        { key: "pending", label: "Pending reviews", href: `/dashboard/shifts?device=${selectedDevice.id}&tab=pending`, count: pending.length },
        { key: "reviewed", label: "Reviewed", href: `/dashboard/shifts?device=${selectedDevice.id}&tab=reviewed` },
      ]} />
      {activeTab !== "shift" && <Card title={activeTab === "pending" ? "Pending reviews" : "Reviewed shifts"} description="Select a shift to see its details.">
        {visibleHistory.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Date</th><th>Shift</th><th>Submitted by</th><th>Status</th><th>Details</th></tr></thead><tbody>{visibleHistory.map((item) => <RecordRow key={item.id}><td>{item.business_date}</td><td>{item.period === "morning" ? "Morning" : "Night"}</td><td>{staff.find((person) => person.id === item.cashier_id)?.full_name ?? "Cashier unavailable"}</td><td><Badge tone={item.status === "closed" ? "good" : "warn"}>{item.status === "closing_review" ? "Closing review" : item.status === "handover_review" ? "Opening review" : "Reviewed"}</Badge></td><td><Link className="open-link record-trigger" href={`${listHref}&record=${item.id}`} scroll={false} aria-label={`View ${item.business_date} ${item.period} shift details`}>View details →</Link></td></RecordRow>)}</tbody></table></div> : <Empty text={activeTab === "pending" ? "No shifts awaiting review." : "No reviewed shifts yet."} />}
      </Card>}
      {detailShift && <RecordDrawer title={`${selectedDevice.name} · ${detailShift.business_date} ${detailShift.period === "morning" ? "Morning" : "Night"}`} backHref={listHref}><div className="shift-drawer-sections">{shiftSummary}{reviewCards}{drawerReports}</div></RecordDrawer>}
      {activeTab === "shift" && <>
      <Card title="Find a shift"><form action="/dashboard/shifts" className="device-add-form"><input type="hidden" name="device" value={selectedDevice.id} /><input type="hidden" name="tab" value="shift" /><label>Date <input name="date" type="date" defaultValue={selectedDate} /></label><label>Period <select name="shift" defaultValue={period}><option value="morning">Morning</option><option value="night">Night</option></select></label><button className="btn secondary">View shift</button></form></Card>
      {shiftSummary}
      {selectedDevice.active && <Card title="Assign or change cashier" description="The assignment stays in place until changed."><DeviceShiftAssignment devices={[selectedDevice]} staff={staff.filter((person) => person.role === "cashier" && person.active)} returnTo={returnTo} /></Card>}
    {reviewCards}
    <Card title="Morning and night assignments" description="Choose the cashier for each device shift. The assignment stays in place until you change it.">
      <div className="tablewrap"><table className="table"><thead><tr><th>Device</th><th>Morning</th><th>Night</th></tr></thead><tbody>{devices.filter((device) => device.id === selectedDevice.id).map((device) => <tr key={device.id}>
        <td><strong>{device.name}</strong></td>
        {(["morning", "night"] as const).map((slot) => <td key={slot}>{staff.find((person) => person.id === assignments.find((assignment) => assignment.device_id === device.id && assignment.period === slot)?.cashier_id)?.full_name ?? "Not assigned"}</td>)}
      </tr>)}</tbody></table></div>
      {!devices.some((device) => device.active) && <Empty text="No devices added yet." />}
    </Card>
    {reportCards}
    </>}
    </>}
  </div>;
}
