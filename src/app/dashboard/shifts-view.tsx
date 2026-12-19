import Link from "next/link";
import { createDevice, correctDeviceReportLine } from "@/app/actions";
import { DeviceShiftAssignment } from "@/components/device-shift-assignment";
import { Badge, Card, Empty, Field } from "@/components/ui";
import { ConfirmForm } from "@/components/confirm-form";
import { businessToday, displayTime } from "@/lib/format";
import type { Actor } from "@/lib/auth";
import type { Company } from "./views";
import { createClient } from "@/lib/supabase/server";
import { formatAmount } from "@/lib/amount-format";
import { cents } from "@/lib/money.mjs";
import { calculatedClosing, formatSignedCents } from "@/lib/reconciliation.mjs";
import { transferEvents, transferState } from "@/lib/transfer-state";
import { ShiftReviewForm, type ShiftReviewRow } from "@/components/shift-review-form";
import { reviewBlockReason } from "@/lib/shift-review-readiness.mjs";

type Client = Awaited<ReturnType<typeof createClient>>;
type Device = { id: string; name: string };
type Shift = { id: string; device_id: string; cashier_id: string; business_date: string; period: string; status: string; previous_shift_id: string | null; sequence_reason: string };
type Assignment = { id: string; device_id: string; cashier_id: string; period: string };
type Balance = { shift_id: string; balance_type_id: string; previous_closing: string | null; opening_amount: string; opening_reason: string; expected_closing: string | null; actual_closing: string | null; opening_review_note: string; opening_reviewed_at: string | null; closing_review_note: string; closing_reviewed_at: string | null };
type Type = { id: string; name: string };
type Staff = { id: string; full_name: string; role: string; active: boolean };
const shiftStatus: Record<string, string> = { assigned: "Not started", open: "In progress", closing_review: "Awaiting review", closed: "Reviewed", handover_review: "Opening review" };

export async function ShiftsView({ supabase, actor, company, date, shift }: { supabase: Client; actor: Actor; company: Company; date?: string; shift?: string }) {
  const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ? date! : businessToday(company.timezone);
  const period = shift === "night" ? "night" : "morning";
  const [deviceResult, shiftResult, assignmentResult, typeResult, staffResult, pendingResult, reviewCapability] = await Promise.all([
    supabase.from("devices").select("id,name").eq("company_id", actor.company_id).eq("active", true).order("name"),
    supabase.from("device_shifts").select("id,device_id,cashier_id,business_date,period,status,previous_shift_id,sequence_reason").eq("company_id", actor.company_id).eq("business_date", selectedDate).eq("period", period),
    supabase.from("device_shift_assignments").select("id,device_id,cashier_id,period").eq("company_id", actor.company_id),
    supabase.from("balance_types").select("id,name").eq("company_id", actor.company_id).order("name"),
    supabase.from("profiles").select("id,full_name,role,active").eq("company_id", actor.company_id).order("full_name"),
    supabase.from("device_shifts").select("id,device_id,cashier_id,business_date,period,status").eq("company_id", actor.company_id).in("status", ["closing_review", "handover_review"]).order("business_date", { ascending: false }).limit(50),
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
  if (pendingResult.error) throw pendingResult.error;
  const devices = (deviceResult.data ?? []) as Device[];
  const shifts = (shiftResult.data ?? []) as Shift[];
  const assignments = (assignmentResult.data ?? []) as Assignment[];
  const types = (typeResult.data ?? []) as Type[];
  const staff = (staffResult.data ?? []) as Staff[];
  const pending = (pendingResult.data ?? []) as Shift[];
  const previousIds = shifts.flatMap((item) => item.previous_shift_id ? [item.previous_shift_id] : []);
  const previousResult = previousIds.length ? await supabase.from("device_shifts").select("id,device_id,cashier_id,business_date,period,status,previous_shift_id,sequence_reason").in("id", previousIds) : { data: [], error: null };
  if (previousResult.error) throw previousResult.error;
  const previousShifts = (previousResult.data ?? []) as Shift[];
  const balanceResult = shifts.length ? await supabase.from("device_shift_balances_app").select("shift_id,balance_type_id,previous_closing,opening_amount,opening_reason,expected_closing,actual_closing,opening_review_note,opening_reviewed_at,closing_review_note,closing_reviewed_at").in("shift_id", shifts.map((item) => item.id)) : { data: [], error: null };
  if (balanceResult.error) throw balanceResult.error;
  const balances = (balanceResult.data ?? []) as Balance[];
  const [allocationResult, reportResult] = shifts.length ? await Promise.all([
    supabase.from("allocations_app").select("id,device_shift_id,balance_type_id,amount").in("device_shift_id", shifts.map((item) => item.id)),
    supabase.from("device_shift_reports").select("id,shift_id").in("shift_id", shifts.map((item) => item.id)),
  ]) : [{ data: [], error: null }, { data: [], error: null }];
  if (allocationResult.error) throw allocationResult.error;
  if (reportResult.error) throw reportResult.error;
  const allocations = (allocationResult.data ?? []) as { id: string; device_shift_id: string; balance_type_id: string; amount: string }[];
  const exclusionResult = shifts.length ? await supabase.rpc("shift_exclusion_status", { p_shifts: shifts.map((item) => item.id) }) : { data: [], error: null };
  const exclusionStatuses = (exclusionResult.data ?? []) as { shift_id: string; has_exclusions: boolean }[];
  const reports = (reportResult.data ?? []) as { id: string; shift_id: string }[];
  const lineResult = reports.length ? await supabase.from("device_shift_report_lines_app").select("id,report_id,label,amount").in("report_id", reports.map((item) => item.id)) : { data: [], error: null };
  if (lineResult.error) throw lineResult.error;
  const lines = (lineResult.data ?? []) as { id: string; report_id: string; label: string; amount: string }[];
  const [lineTypesResult, acknowledgementResult, transferData] = await Promise.all([
    lines.length ? supabase.from("device_shift_report_lines").select("id,balance_type_id").in("id", lines.map((line) => line.id)) : Promise.resolve({ data: [], error: null }),
    allocations.length ? supabase.from("acknowledgements").select("allocation_id,status").in("allocation_id", allocations.map((allocation) => allocation.id)) : Promise.resolve({ data: [], error: null }),
    transferEvents(supabase, [], allocations.map((allocation) => allocation.id)),
  ]);
  if (lineTypesResult.error) throw lineTypesResult.error;
  if (acknowledgementResult.error) throw acknowledgementResult.error;
  const lineTypes = (lineTypesResult.data ?? []) as { id: string; balance_type_id: string | null }[];
  const acknowledgements = (acknowledgementResult.data ?? []) as { allocation_id: string; status: string }[];
  const reportCorrectionsResult = lines.length ? await supabase.from("device_report_corrections_app").select("line_id,corrected_amount,reason,author_id,created_at").in("line_id", lines.map((item) => item.id)).order("created_at", { ascending: false }).order("id", { ascending: false }) : { data: [], error: null };
  if (reportCorrectionsResult.error) throw reportCorrectionsResult.error;
  const reportCorrections = (reportCorrectionsResult.data ?? []) as { line_id: string; corrected_amount: string; reason: string; author_id: string; created_at: string }[];

  const ids = [...allocations, ...lines].map((item) => item.id);
  const correctionResult = ids.length ? await supabase.from("corrections_app").select("target_id,corrected_amount").in("target_id", ids).order("created_at", { ascending: false }).order("id", { ascending: false }) : { data: [], error: null };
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
      return acknowledgement ? acknowledgement.status === "received" : transferState(transferData.events, transferData.reviews, "allocation", entry.id).status === "Confirmed";
    }).map(effective);
    const receivedTotal = received.reduce((sum, amount) => sum + cents(amount), BigInt(0));
    const expected = reported === null ? null : calculatedClosing(balance.opening_amount, received, [reported]);
    const difference = expected === null || balance.actual_closing === null ? null : cents(balance.actual_closing) - expected;
    return { balance, reported, receivedTotal, expected, difference };
  });

  return <div className="grid">
    <div className="banner warn span12">Device shifts are being built. Do not use them for live records yet.</div>
    <Card title={`Shifts awaiting review (${pending.length})`} description="Cashiers can start other dates while these are waiting. Select a shift to review its details.">
      {pending.length ? <div className="stack">{pending.map((item) => <Link key={item.id} href={`/dashboard/operations?tab=shifts&date=${item.business_date}&shift=${item.period}`}>
        {devices.find((device) => device.id === item.device_id)?.name ?? "Device"} · {item.business_date} {item.period} · {staff.find((person) => person.id === item.cashier_id)?.full_name ?? "Cashier"}
      </Link>)}</div> : <p className="tiny">No shifts waiting for review.</p>}
    </Card>
    {shifts.filter((item) => item.status === "handover_review" || item.status === "closing_review").map((item) => {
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
      return <Card key={item.id} title={`Review ${devices.find((device) => device.id === item.device_id)?.name ?? "device"} · ${item.business_date} ${item.period}`} description={item.status === "handover_review" ? "Compare the handover balances." : "Operational shift review, including all recorded transfers."}>
        {(exclusionResult.error || !exclusionStatus) && <p className="form-warning">Reconciliation exclusion status is unavailable. The figures below include all transfers and cannot be used as a clean reconciliation.</p>}
        {hasExclusions && <p className="form-warning">This shift includes an allocation excluded from reconciliation. The comparison below still includes it, and the recorded closing may also reflect it. Review the source records before reconciling real funds.</p>}
        {item.status === "handover_review" && <div className="tablewrap"><table className="table"><thead><tr><th>Balance type</th><th>Previous closing</th><th>Opening</th><th>Difference</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id} className={row.needsNote ? "shift-review-difference" : undefined}><td>{row.name}</td><td>{row.expected === null ? "Unavailable" : formatAmount(row.expected)}</td><td>{formatAmount(row.actual)}</td><td>{row.difference ?? "Unavailable"}</td></tr>)}</tbody></table></div>}
        {item.status === "closing_review" && <><p className="tiny">Expected closing = opening + confirmed received - money reported. Difference = device closing - expected. Older free-text reports cannot be matched automatically.</p><div className="tablewrap"><table className="table"><thead><tr><th>Balance type</th><th>Opening</th><th>Confirmed received</th><th>Money reported</th><th>Expected closing</th><th>Device closing</th><th>Difference</th></tr></thead><tbody>{closingRows.map(({ balance, reported, receivedTotal, expected, difference }) => <tr key={balance.balance_type_id} className={difference === null || difference !== BigInt(0) ? "shift-review-difference" : undefined}><td><strong>{types.find((type) => type.id === balance.balance_type_id)?.name ?? "Balance"}</strong></td><td>{formatAmount(balance.opening_amount)}</td><td>{formatSignedCents(receivedTotal)}</td><td>{reported === null ? "Not linked" : formatAmount(reported)}</td><td>{expected === null ? "Unavailable" : formatSignedCents(expected)}</td><td>{balance.actual_closing === null ? "Not recorded" : formatAmount(balance.actual_closing)}</td><td>{difference === null ? <Badge tone="warn">Unavailable</Badge> : <Badge tone={difference === BigInt(0) ? "good" : "bad"}>{formatSignedCents(difference)}</Badge>}</td></tr>)}</tbody></table></div></>}
        <ShiftReviewForm shiftId={item.id} returnTo={`/dashboard/operations?tab=shifts&date=${selectedDate}&shift=${period}`} rows={rows} blockedReason={blockedReason} hasExclusions={hasExclusions} />
      </Card>;
    })}
    <Card title="Morning and night assignments" description="Choose the cashier for each device shift. The assignment stays in place until you change it; dates below are for viewing shift records.">
      <div className="tablewrap"><table className="table"><thead><tr><th>Device</th><th>Morning</th><th>Night</th></tr></thead><tbody>{devices.map((device) => <tr key={device.id}>
        <td><strong>{device.name}</strong></td>
        {(["morning", "night"] as const).map((slot) => <td key={slot}>{staff.find((person) => person.id === assignments.find((assignment) => assignment.device_id === device.id && assignment.period === slot)?.cashier_id)?.full_name ?? "Not assigned"}</td>)}
      </tr>)}</tbody></table></div>
      {!devices.length && <Empty text="No devices added yet." />}
    </Card>
    <Card title="Assign or change cashier" description="Select a device and Morning or Night. No date is needed.">
      <DeviceShiftAssignment devices={devices} staff={staff.filter((person) => person.role === "cashier" && person.active)} returnTo={`/dashboard/operations?tab=shifts&date=${selectedDate}&shift=${period}`} />
    </Card>
    <Card title="Device shifts">
      <form action="/dashboard/operations" className="date-filter">
        <input type="hidden" name="tab" value="shifts" /><input type="hidden" name="shift" value={period} />
        <label htmlFor="device-date">View records for date</label><input id="device-date" name="date" type="date" defaultValue={selectedDate} required /><button className="btn secondary small">View shifts</button>
      </form>
      <div className="inline">
        {(["morning", "night"] as const).map((item) => <Link key={item} className={`btn ${period === item ? "" : "secondary"} small`} href={`/dashboard/operations?tab=shifts&date=${selectedDate}&shift=${item}`}>{item === "morning" ? "Morning" : "Night"}</Link>)}
      </div>
      <div className="tablewrap"><table className="table"><thead><tr><th>Device</th><th>Cashier</th><th>Status</th><th>Earlier shift</th></tr></thead><tbody>
        {devices.map((device) => { const current = shifts.find((item) => item.device_id === device.id); const previous = previousShifts.find((item) => item.id === current?.previous_shift_id); return <tr key={device.id}>
          <td><strong>{device.name}</strong></td><td>{staff.find((person) => person.id === current?.cashier_id)?.full_name ?? "Not assigned"}</td><td><Badge tone={current ? "neutral" : "warn"}>{current ? shiftStatus[current.status] ?? current.status.replaceAll("_", " ") : "Not started"}</Badge>{current && balances.some((balance) => balance.shift_id === current.id && ((balance.opening_reviewed_at && balance.opening_review_note) || (balance.closing_reviewed_at && balance.closing_review_note))) && <details><summary>Review notes</summary>{balances.filter((balance) => balance.shift_id === current.id).map((balance) => <div key={balance.balance_type_id}><strong>{types.find((type) => type.id === balance.balance_type_id)?.name ?? "Balance"}</strong>{balance.opening_reviewed_at && balance.opening_review_note && <p>Opening: {balance.opening_review_note}</p>}{balance.closing_reviewed_at && balance.closing_review_note && <p>Closing: {balance.closing_review_note}</p>}</div>)}</details>}</td>
          <td>{current ? <>{previous ? previous.business_date + " " + previous.period : "None linked"}{current.sequence_reason && <p className="tiny">Skipped shift: {current.sequence_reason}</p>}</> : "?"}</td>
        </tr>; })}
      </tbody></table></div>
      {!devices.length && <Empty text="No devices added yet." />}
    </Card>
    {reports.length > 0 && <Card title="Shift reports"><div className="tablewrap"><table className="table"><thead><tr><th>Device</th><th>Cashier</th><th>Reported amounts</th></tr></thead><tbody>{reports.map((report) => { const shift = shifts.find((item) => item.id === report.shift_id); return <tr key={report.id}><td>{devices.find((device) => device.id === shift?.device_id)?.name ?? "Device"}</td><td>{staff.find((person) => person.id === shift?.cashier_id)?.full_name ?? "?"}</td><td>{lines.filter((line) => line.report_id === report.id).map((line) => <div key={line.id}>{line.label}: {formatAmount(reportCorrections.find((correction) => correction.line_id === line.id)?.corrected_amount ?? line.amount)}
      <details><summary>Correction and history</summary>{reportCorrections.filter((correction) => correction.line_id === line.id).map((correction) => <p className="tiny" key={correction.created_at}>{formatAmount(correction.corrected_amount)} - {correction.reason} - {staff.find((person) => person.id === correction.author_id)?.full_name ?? "Admin"} - {displayTime(correction.created_at, company.timezone)}</p>)}
      {shift?.status === "closed" && <p className="form-warning">Correcting a reviewed report reopens the shift for review. The prior approval is kept in activity history.</p>}
      <ConfirmForm action={correctDeviceReportLine} message={shift?.status === "closed" ? "Record this correction and reopen the shift for review?" : "Record this correction?"} className="inline"><input type="hidden" name="return_to" value={`/dashboard/operations?tab=shifts&date=${selectedDate}&shift=${period}`} /><input type="hidden" name="line_id" value={line.id} /><Field label="Correct amount" name="amount" required /><Field label="Reason" name="reason" required /><button className="btn secondary small">Save correction</button></ConfirmForm></details></div>)}</td></tr>; })}</tbody></table></div></Card>}
    <Card title="Add device"><form action={createDevice} className="inline"><Field label="Device name" name="name" required placeholder="Device 1" /><button className="btn secondary">Add device</button></form></Card>
  </div>;
}
