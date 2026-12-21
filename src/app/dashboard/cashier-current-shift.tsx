import Link from "next/link";
import { prepareDeviceShift, closeDeviceShift } from "@/app/actions";
import { DeviceShiftOpening } from "@/components/device-shift-opening";
import { ShiftReportForm, type BalanceLine } from "@/components/shift-report-form";
import { TransferResponse } from "@/components/transfer-response";
import { CashierReceivedList, type ReceivedTransfer } from "@/components/cashier-received-list";
import { ConfirmForm } from "@/components/confirm-form";
import { SubmitButton } from "@/components/submit-button";
import { Badge, Card, Empty, Field } from "@/components/ui";
import { formatAmount, formatBalanceAmount } from "@/lib/amount-format";
import { businessToday, displayDate, displayTime, transferTimeIssue } from "@/lib/format";
import { cents } from "@/lib/money.mjs";
import { formatSignedCents } from "@/lib/reconciliation.mjs";
import { defaultCashierShiftStep } from "@/lib/cashier-shift-step.mjs";
import { transferEvents, transferState, isCreditedTransfer } from "@/lib/transfer-state";
import type { Actor } from "@/lib/auth";
import type { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;
type Shift = { id: string; device_id: string; business_date: string; period: string; status: string };
type Assignment = { id: string; device_id: string; period: string };
type BalanceType = { id: string; name: string; active: boolean };
type Allocation = { id: string; device_shift_id: string | null; business_date: string; balance_type_id: string; amount: string; created_at: string; sent_at: string | null; reference: string; notes: string };

const statusLabel: Record<string, string> = { assigned: "Opening needed", open: "In progress", closing_review: "Awaiting review", closed: "Reviewed", handover_review: "Opening review" };

export async function CashierCurrentShift({ supabase, actor, timezone, testDate, testShift, assignmentId, step }: { supabase: Client; actor: Actor; timezone?: string; testDate?: string; testShift?: "morning" | "night"; assignmentId?: string; step?: string }) {
  const companyResult = timezone ? { data: { timezone }, error: null } : await supabase.from("companies").select("timezone").eq("id", actor.company_id).single();
  if (companyResult.error) throw companyResult.error;
  const day = testDate ?? businessToday(companyResult.data.timezone);
  const [shiftResult, assignmentResult, deviceResult, typeResult, allocationResult, ackResult, senderResult] = await Promise.all([
    supabase.from("device_shifts").select("id,device_id,business_date,period,status").eq("cashier_id", actor.id).eq("business_date", day),
    supabase.from("device_shift_assignments").select("id,device_id,period").eq("cashier_id", actor.id),
    supabase.from("devices").select("id,name").eq("company_id", actor.company_id),
    supabase.from("balance_types").select("id,name,active").eq("company_id", actor.company_id).order("name"),
    supabase.from("allocations_app").select("id,device_shift_id,business_date,balance_type_id,amount,created_at,sent_at,reference,notes").eq("cashier_id", actor.id).eq("business_date", day).order("created_at", { ascending: false }),
    supabase.from("acknowledgements").select("allocation_id,status,created_at,note").eq("cashier_id", actor.id),
    supabase.rpc("my_allocation_senders"),
  ]);
  for (const result of [shiftResult, assignmentResult, deviceResult, typeResult, allocationResult, ackResult, senderResult]) if (result.error) throw result.error;
  const shifts = (shiftResult.data ?? []) as Shift[];
  const assignments = (assignmentResult.data ?? []) as Assignment[];
  const devices = (deviceResult.data ?? []) as { id: string; name: string }[];
  const types = (typeResult.data ?? []) as BalanceType[];
  const allocations = (allocationResult.data ?? []) as Allocation[];
  const acknowledgements = (ackResult.data ?? []) as { allocation_id: string; status: string; created_at: string; note: string }[];
  const senders = (senderResult.data ?? []) as { allocation_id: string; sender_name: string }[];
  const [correctionResult, events] = await Promise.all([
    allocations.length ? supabase.from("corrections_app").select("target_id,original_amount,corrected_amount,reason,created_at").eq("target_kind", "allocation").in("target_id", allocations.map((item) => item.id)).order("created_at", { ascending: false }).order("id", { ascending: false }) : Promise.resolve({ data: [], error: null }),
    transferEvents(supabase, [], allocations.map((item) => item.id)),
  ]);
  if (correctionResult.error) throw correctionResult.error;
  const corrections = (correctionResult.data ?? []) as { target_id: string; original_amount: string; corrected_amount: string; reason: string; created_at: string }[];
  const effectiveAmount = (item: Allocation) => corrections.find((correction) => correction.target_id === item.id)?.corrected_amount ?? item.amount;
  const transferStatus = (item: Allocation) => {
    const legacy = acknowledgements.find((ack) => ack.allocation_id === item.id);
    return legacy ? legacy.status === "received" ? "Confirmed" : "Problem reported" : transferState(events.events, events.reviews, "allocation", item.id).status;
  };
  const pending = allocations.filter((item) => transferStatus(item) === "Awaiting your confirmation");
  const slots: { assignment: Assignment | null; shift: Shift | undefined }[] = assignments.map((assignment) => ({ assignment, shift: shifts.find((shift) => shift.device_id === assignment.device_id && shift.period === assignment.period) }));
  for (const shift of shifts) if (!slots.some((slot) => slot.shift?.id === shift.id)) slots.push({ assignment: null, shift });
  const selectedSlot = [...slots].sort((a, b) => {
    if (assignmentId && a.assignment?.id !== b.assignment?.id) {
      if (a.assignment?.id === assignmentId) return -1;
      if (b.assignment?.id === assignmentId) return 1;
    }
    const aPeriod = a.assignment?.period ?? a.shift?.period;
    const bPeriod = b.assignment?.period ?? b.shift?.period;
    if (testShift && aPeriod !== bPeriod) return aPeriod === testShift ? -1 : 1;
    const aPending = pending.some((item) => item.device_shift_id === a.shift?.id);
    const bPending = pending.some((item) => item.device_shift_id === b.shift?.id);
    if (aPending !== bPending) return aPending ? -1 : 1;
    const priority: Record<string, number> = { open: 0, assigned: 1, closing_review: 3, closed: 4 };
    return (priority[a.shift?.status ?? ""] ?? 2) - (priority[b.shift?.status ?? ""] ?? 2) || (aPeriod ?? "").localeCompare(bPeriod ?? "");
  })[0];
  const assignment = selectedSlot?.assignment;
  const activeShift = selectedSlot?.shift;
  const deviceId = activeShift?.device_id ?? assignment?.device_id;
  const deviceName = devices.find((device) => device.id === deviceId)?.name ?? "Device";
  const period = activeShift?.period ?? assignment?.period;
  const activePending = pending.filter((item) => item.device_shift_id === activeShift?.id);
  const unresolvedForClosing = allocations.some((item) => item.device_shift_id === activeShift?.id && !isCreditedTransfer(transferStatus(item)));
  const legacyDifferenceForClosing = allocations.some((item) => item.device_shift_id === activeShift?.id && acknowledgements.some((ack) => ack.allocation_id === item.id && ack.status === "difference"));
  const stepUrl = (target: string) => `/dashboard?${assignment ? `assignment=${assignment.id}&` : ""}step=${target}`;

  const [balanceResult, handoverResult, reportResult] = activeShift ? await Promise.all([
    supabase.from("device_shift_balances_app").select("balance_type_id,opening_amount,actual_closing").eq("shift_id", activeShift.id),
    supabase.rpc("device_handover", { p_shift: activeShift.id }),
    supabase.from("device_shift_reports").select("id").eq("shift_id", activeShift.id).maybeSingle(),
  ]) : [{ data: [], error: null }, { data: [], error: null }, { data: null, error: null }];
  for (const result of [balanceResult, handoverResult, reportResult]) if (result.error) throw result.error;
  const balances = (balanceResult.data ?? []) as { balance_type_id: string; opening_amount: string; actual_closing: string | null }[];
  const previous = (handoverResult.data ?? []) as { balance_type_id: string; previous_closing: string | null }[];
  const report = reportResult.data as { id: string } | null;
  const defaultStep = defaultCashierShiftStep(activeShift?.status, activePending.length, report !== null);
  const selectedStep = step === "opening" || step === "confirm" || step === "received" || step === "closing" ? step : defaultStep;
  const balanceTypes = types.filter((type) => type.active || balances.some((balance) => balance.balance_type_id === type.id) || previous.some((item) => item.balance_type_id === type.id));
  const confirmed = allocations.filter((item) => item.device_shift_id === activeShift?.id && isCreditedTransfer(transferStatus(item)));
  const lines: BalanceLine[] = balances.map((balance) => ({
    id: balance.balance_type_id,
    name: types.find((type) => type.id === balance.balance_type_id)?.name ?? "Balance",
    opening: balance.opening_amount,
    transferred: formatSignedCents(confirmed.filter((item) => item.balance_type_id === balance.balance_type_id).reduce((total, item) => total + cents(effectiveAmount(item)), BigInt(0))).replaceAll(",", ""),
  }));
  const reportLinesResult = report ? await supabase.from("device_shift_report_lines_app").select("id,label,amount").eq("report_id", report.id) : { data: [], error: null };
  if (reportLinesResult.error) throw reportLinesResult.error;
  const reportLines = (reportLinesResult.data ?? []) as { id: string; label: string; amount: string }[];
  const reportCorrectionResult = reportLines.length ? await supabase.from("device_report_corrections_app").select("line_id,corrected_amount").in("line_id", reportLines.map((line) => line.id)).order("created_at", { ascending: false }).order("id", { ascending: false }) : { data: [], error: null };
  if (reportCorrectionResult.error) throw reportCorrectionResult.error;
  const reportCorrections = (reportCorrectionResult.data ?? []) as { line_id: string; corrected_amount: string }[];
  const receivedItems: ReceivedTransfer[] = confirmed.map((item) => {
    const receiptEvents = events.events.filter((event) => event.allocation_id === item.id);
    const legacy = acknowledgements.find((ack) => ack.allocation_id === item.id);
    const itemCorrections = corrections.filter((correction) => correction.target_id === item.id);
    const confirmation = legacy?.created_at ?? receiptEvents.find((event) => event.status === "confirmed")?.created_at;
    return {
      id: item.id,
      type: types.find((type) => type.id === item.balance_type_id)?.name ?? "Balance",
      amount: formatBalanceAmount(effectiveAmount(item), types.find((type) => type.id === item.balance_type_id)?.name),
      sender: senders.find((sender) => sender.allocation_id === item.id)?.sender_name ?? "the confirmer",
      reference: item.reference,
      sent: item.sent_at ? `${displayTime(item.sent_at, companyResult.data.timezone)} (${companyResult.data.timezone})` : "Not recorded",
      date: displayDate(item.business_date),
      deviceShift: `${deviceName} | ${period === "morning" ? "Morning" : "Night"}`,
      timeIssue: transferTimeIssue(item.sent_at, confirmation),
      notes: item.notes,
      history: <ul className="cashier-received-history">
        <li>Recorded {displayTime(item.created_at, companyResult.data.timezone)} ({companyResult.data.timezone})</li>
        {legacy && <li>{legacy.status === "received" ? "Receipt confirmed" : "Problem reported"} {displayTime(legacy.created_at, companyResult.data.timezone)}{legacy.note && <> - {legacy.note}</>}</li>}
        {receiptEvents.map((event) => <li key={event.id}>{event.status === "confirmed" ? "Receipt confirmed" : event.status === "recorded" ? "Transfer recorded" : "Problem reported"} {displayTime(event.created_at, companyResult.data.timezone)}{event.reason && <> - {event.reason}</>}{events.reviews.filter((review) => review.response_id === event.id).map((review) => <p key={review.created_at}>Reviewed {displayTime(review.created_at, companyResult.data.timezone)}: {review.note}</p>)}</li>)}
        {itemCorrections.map((correction, index) => <li key={index}>Amount corrected from {formatAmount(correction.original_amount)} to {formatAmount(correction.corrected_amount)} on {displayTime(correction.created_at, companyResult.data.timezone)} - {correction.reason}</li>)}
      </ul>,
    };
  });

  return <div className="cashier-home">
    <header className="cashier-shift-heading">
      <div className="cashier-shift-title"><h1>{assignment || activeShift ? deviceName : "No shift assigned"}</h1><p>{period ? `${period === "morning" ? "Morning" : "Night"} shift` : "Ask your admin to assign a device shift."}</p></div>
      {(assignment || activeShift) && <Badge tone="neutral">{activeShift ? statusLabel[activeShift.status] ?? activeShift.status : "Not started"}</Badge>}
    </header>
    {(assignment || activeShift) && <>
      <nav className="cashier-step-tabs" aria-label="Shift details">
        <Link href={stepUrl("opening")} className={selectedStep === "opening" ? "active" : ""} aria-current={selectedStep === "opening" ? "page" : undefined}>Opening balance</Link>
        <Link href={stepUrl("confirm")} className={selectedStep === "confirm" ? "active" : ""} aria-current={selectedStep === "confirm" ? "page" : undefined}>Confirm transfers{activePending.length > 0 ? ` (${activePending.length})` : ""}</Link>
        <Link href={stepUrl("received")} className={selectedStep === "received" ? "active" : ""} aria-current={selectedStep === "received" ? "page" : undefined}>Money received</Link>
        <Link href={stepUrl("closing")} className={selectedStep === "closing" ? "active" : ""} aria-current={selectedStep === "closing" ? "page" : undefined}>Closing balance</Link>
      </nav>
      {slots.length > 1 && <nav className="cashier-shift-switcher" aria-label="Choose assigned shift">{slots.map((slot) => { const key = slot.assignment?.id ?? slot.shift!.id; const name = devices.find((device) => device.id === (slot.assignment?.device_id ?? slot.shift?.device_id))?.name ?? "Device"; const label = `${name} · ${(slot.assignment?.period ?? slot.shift?.period) === "morning" ? "Morning" : "Night"}`; return <Link key={key} className={slot === selectedSlot ? "active" : ""} href={slot.assignment ? `/dashboard?assignment=${slot.assignment.id}&step=${selectedStep}` : `/dashboard/history?record=${slot.shift!.id}`}>{label}</Link>; })}</nav>}
      {selectedStep === "opening" && <div className="cashier-step-panel">
        {!activeShift && assignment && <Card title="Start this shift"><p>Start the shift before entering opening balances.</p><form action={prepareDeviceShift}><input type="hidden" name="assignment_id" value={assignment.id} /><input type="hidden" name="business_date" value={day} /><input type="hidden" name="return_to" value={stepUrl("opening")} /><SubmitButton pendingLabel="Starting shift…">Start shift</SubmitButton></form></Card>}
        {activeShift && <Card title="Shift balance handover" description="Previous shift closing balance compared with this shift's opening balance.">
          <div className="cashier-balance-table"><div className="cashier-balance-head"><span>Balance type</span><span>Previous shift closing balance</span><span>Current shift opening balance</span></div>
            {balanceTypes.map((type) => { const prior = previous.find((item) => item.balance_type_id === type.id)?.previous_closing ?? null; const entered = balances.find((item) => item.balance_type_id === type.id)?.opening_amount ?? null; const mismatch = prior !== null && entered !== null && cents(prior) !== cents(entered); return <div className={`cashier-balance-line${mismatch ? " mismatch" : ""}`} key={type.id}><strong>{type.name}</strong><span>{prior === null ? "Not recorded" : formatBalanceAmount(prior, type.name)}</span><span>{entered === null ? "Not entered" : formatBalanceAmount(entered, type.name)}{mismatch && <small>Difference</small>}</span></div>; })}
          </div>
        </Card>}
        {activeShift?.status === "assigned" && <Card title="Enter opening balances"><DeviceShiftOpening shiftId={activeShift.id} types={types.filter((type) => type.active)} previous={previous} returnTo={stepUrl("opening")} /></Card>}
      </div>}
      {selectedStep === "confirm" && <Card title="Confirm transfer receipt" description="Check each amount sent to this shift, then confirm that you received it.">
        {activePending.length ? <div className="cashier-confirm-list">{activePending.map((item) => <div className="cashier-transfer-card" key={item.id}>
          <div className="receipt-details"><strong>{types.find((type) => type.id === item.balance_type_id)?.name ?? "Balance"} | {formatBalanceAmount(effectiveAmount(item), types.find((type) => type.id === item.balance_type_id)?.name)}</strong><dl><div><dt>From</dt><dd>{senders.find((sender) => sender.allocation_id === item.id)?.sender_name ?? "Confirmer"}</dd></div><div><dt>Business date</dt><dd>{displayDate(item.business_date)}</dd></div><div><dt>Sent</dt><dd>{displayTime(item.sent_at ?? item.created_at, companyResult.data.timezone)} ({companyResult.data.timezone})</dd></div><div><dt>Device and shift</dt><dd>{deviceName} | {period === "morning" ? "Morning" : "Night"}</dd></div><div><dt>Reference</dt><dd>{item.reference || "Not provided"}</dd></div><div><dt>Note</dt><dd>{item.notes || "None"}</dd></div></dl>{transferTimeIssue(item.sent_at) && <p className="form-warning">{transferTimeIssue(item.sent_at)}</p>}</div>
          <TransferResponse id={item.id} kind="allocation" amount={effectiveAmount(item)} typeName={types.find((type) => type.id === item.balance_type_id)?.name ?? "Balance"} sender={senders.find((sender) => sender.allocation_id === item.id)?.sender_name ?? "the confirmer"} returnTo={stepUrl("confirm")} />
        </div>)}</div> : <><Empty text="No transfers are awaiting confirmation for this shift." /><p><Link href={stepUrl("received")}>View confirmed money received</Link></p></>}
      </Card>}
      {selectedStep === "received" && <Card title="Money received" description="Confirmed transfers received for this shift.">
        {activePending.length > 0 && <p className="cashier-pending-count">{activePending.length} transfer{activePending.length === 1 ? "" : "s"} awaiting confirmation. <Link href={stepUrl("confirm")}>Confirm transfers</Link></p>}
        {receivedItems.length ? <CashierReceivedList items={receivedItems} /> : <Empty text="No confirmed allocations for this shift yet." />}
      </Card>}
      {selectedStep === "closing" && <div className="cashier-step-panel">
        {activeShift?.status === "open" ? <section className="card cashier-close-card">
          {legacyDifferenceForClosing && <p className="form-warning">An older receipt is marked as a difference. Contact your admin; it cannot be resolved on this screen.</p>}
          {report ? <ConfirmForm action={closeDeviceShift} message="Submit closing balances for review?" className="cashier-close-form"><input type="hidden" name="shift_id" value={activeShift.id} /><input type="hidden" name="return_to" value={stepUrl("closing")} /><h2>Close shift</h2><p className="tiny">The report is already saved. Enter closing balances to finish this shift.</p><div className="shift-entry-grid">{lines.map((line) => <div key={line.id}><input type="hidden" name="type_id" value={line.id} /><Field label={`${line.name} closing balance`} name="line_amount" required /></div>)}</div>{unresolvedForClosing && <p className="form-warning">Confirm or resolve all transfers for this shift before submitting its closing balance.</p>}<SubmitButton pendingLabel="Submitting closing…" disabled={unresolvedForClosing}>Submit closing for review</SubmitButton></ConfirmForm>
            : <ShiftReportForm shiftId={activeShift.id} lines={lines} returnTo={stepUrl("closing")} hasUnresolvedTransfers={unresolvedForClosing} />}
        </section> : activeShift?.status === "closing_review" || activeShift?.status === "closed" ? <Card title="Closing balances on device" description={activeShift.status === "closed" ? "Reviewed by the admin." : "Submitted for admin review."}>
          <div className="cashier-allocation-list">{balances.map((balance) => <div key={balance.balance_type_id}><span>{types.find((type) => type.id === balance.balance_type_id)?.name ?? "Balance"}</span><strong>{balance.actual_closing === null ? "Not recorded" : formatBalanceAmount(balance.actual_closing, types.find((type) => type.id === balance.balance_type_id)?.name)}</strong></div>)}</div>
        </Card> : <Card title="Closing balance"><Empty text="Save opening balances before you close this shift." /></Card>}
        {reportLines.length > 0 && <Card title="Amount deducted"><div className="cashier-allocation-list">{reportLines.map((line) => <div key={line.id}><span>{line.label}</span><strong>{formatAmount(reportCorrections.find((correction) => correction.line_id === line.id)?.corrected_amount ?? line.amount)}</strong></div>)}</div></Card>}
      </div>}
    </>}
    <Link className="cashier-history-link" href="/dashboard/history">View shift history →</Link>
  </div>;
}
