import { startSimpleCashierShift, finishSimpleCashierShift } from "@/app/actions";
import { SubmitButton } from "@/components/submit-button";
import { Empty } from "@/components/ui";
import { DashboardTabs } from "@/components/dashboard-tabs";
import { ShiftBalanceEditor } from "@/components/shift-balance-editor";
import { balanceCurrencySymbol } from "@/lib/amount-format";
import { businessToday, currentShiftPeriod, shiftDisplayLabel } from "@/lib/format";
import { CashierReportCells } from "./cashier-report-cells";
import styles from "./confirmer.module.css";
import type { Actor } from "@/lib/auth";
import type { createClient } from "@/lib/supabase/server";
import type { Company } from "./views";

type Client = Awaited<ReturnType<typeof createClient>>;
type Shift = { id: string; device_id: string; period: string; status: string; business_date: string };
type Assignment = { id: string; device_id: string; period: string };
type Type = { id: string; name: string; active: boolean };
type Summary = { balance_type_id: string; opening: string; received: string; last_wallet: string | null; cashier_entered: boolean };

export async function SimpleCashierView({ supabase, actor, company, date, assignmentId, shiftId, deviceId, period }: { supabase: Client; actor: Actor; company: Company; date?: string; assignmentId?: string; shiftId?: string; deviceId?: string; period?: string }) {
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : businessToday(company.timezone);
  const [shiftResult, assignmentResult, typeResult, deviceResult] = await Promise.all([
    supabase.from("device_shifts").select("id,device_id,period,status,business_date").eq("cashier_id", actor.id).eq("business_date", day),
    supabase.from("device_shift_assignments").select("id,device_id,period").eq("cashier_id", actor.id),
    supabase.from("balance_types").select("id,name,active").eq("company_id", actor.company_id).order("name"),
    supabase.from("devices").select("id,name").eq("company_id", actor.company_id),
  ]);
  for (const result of [shiftResult, assignmentResult, typeResult, deviceResult]) if (result.error) throw result.error;
  const shifts = (shiftResult.data ?? []) as Shift[];
  const assignments = (assignmentResult.data ?? []) as Assignment[];
  const devices = (deviceResult.data ?? []) as { id: string; name: string }[];
  const types = (typeResult.data ?? []) as Type[];
  const slots: { assignment?: Assignment; shift?: Shift }[] = assignments.map((assignment) => ({ assignment, shift: shifts.find((item) => item.device_id === assignment.device_id && item.period === assignment.period) }));
  for (const shift of shifts) if (!slots.some((slot) => slot.shift?.id === shift.id)) slots.push({ shift });
  const selectedDeviceId = deviceId ?? slots.find((slot) => shiftId && slot.shift?.id === shiftId)?.shift?.device_id ?? slots.find((slot) => assignmentId && slot.assignment?.id === assignmentId)?.assignment?.device_id ?? slots[0]?.assignment?.device_id ?? slots[0]?.shift?.device_id;
  const deviceSlots = slots.filter((slot) => (slot.shift?.device_id ?? slot.assignment?.device_id) === selectedDeviceId && (slot.assignment || (shiftId && slot.shift?.id === shiftId)));
  const selected = deviceSlots.find((slot) => shiftId && slot.shift?.id === shiftId)
    ?? deviceSlots.find((slot) => assignmentId && slot.assignment?.id === assignmentId)
    ?? deviceSlots.find((slot) => period && (slot.shift?.period ?? slot.assignment?.period) === period)
    ?? deviceSlots.find((slot) => slot.shift?.period === currentShiftPeriod(company.timezone))
    ?? deviceSlots[0];
  const shift = selected?.shift;
  const assignment = selected?.assignment;
  const device = devices.find((item) => item.id === (shift?.device_id ?? assignment?.device_id));
  const activePeriod = shift?.period ?? assignment?.period;
  const returnTo = selectedDeviceId && activePeriod ? `/dashboard?device=${selectedDeviceId}&shift=${activePeriod}` : "/dashboard";
  const [summaryResult, reportResult, nextShiftResult, balanceResult] = await Promise.all([
    shift ? supabase.rpc("simple_cashier_wallet_summary", { p_date: day, p_shift: shift.id }) : Promise.resolve({ data: [], error: null }),
    shift ? supabase.rpc("staff_daily_money_summary", { p_date: day, p_shift: shift.id }) : Promise.resolve({ data: [], error: null }),
    shift?.status === "finished" ? supabase.from("device_shifts").select("id").eq("previous_shift_id", shift.id).limit(1) : Promise.resolve({ data: [], error: null }),
    selectedDeviceId && activePeriod ? supabase.from("reported_shift_balances").select("balance_type_id,opening_amount,closing_amount").eq("actor_id", actor.id).eq("business_date", day).eq("period", activePeriod).eq("device_id", selectedDeviceId) : Promise.resolve({ data: [], error: null }),
  ]);
  if (summaryResult.error) throw summaryResult.error;
  if (reportResult.error) throw reportResult.error;
  if (nextShiftResult.error) throw nextShiftResult.error;
  if (balanceResult.error) throw balanceResult.error;
  const canEditFinished = shift?.status === "finished" && !nextShiftResult.data?.length;
  const reports = (reportResult.data ?? []) as { balance_type_id: string; received: string; remaining: string }[];
  const summary = ((summaryResult.data ?? []) as Summary[]).filter((entry) => types.some((type) => type.id === entry.balance_type_id));
  const tabPeriods = [...new Set(deviceSlots.map((slot) => slot.shift?.period ?? slot.assignment?.period).filter((value): value is string => !!value))];
  return <div className="grid simple-workspace">
    {selectedDeviceId && activePeriod && tabPeriods.length > 0 && <div className="span12 shift-tabs-with-balances"><DashboardTabs label="Assigned shifts" active={activePeriod} items={tabPeriods.map((value) => ({
      key: value, label: shiftDisplayLabel(value, true), href: `/dashboard?device=${selectedDeviceId}&shift=${value}`,
    }))} /><ShiftBalanceEditor day={day} period={activePeriod} deviceId={selectedDeviceId} types={types.filter(type => type.active || (balanceResult.data ?? []).some(row => row.balance_type_id === type.id))} balances={(balanceResult.data ?? []) as { balance_type_id: string; opening_amount: string | null; closing_amount: string | null }[]} returnTo={returnTo} /></div>}
    <section className={styles.panel} aria-label="My shift report">
      <div className={styles.heading}><h2>{device?.name ?? "My device"} · {shiftDisplayLabel(activePeriod, true)}</h2></div>
      {!selected && <Empty text="No device has been assigned to you." />}
      {selected && (!shift || shift.status === "assigned") && assignment && <div className={styles.heading}><form action={startSimpleCashierShift} className="simple-transfer-form" data-managed-submit>
        <input type="hidden" name="assignment_id" value={assignment.id} /><input type="hidden" name="business_date" value={day} /><input type="hidden" name="return_to" value={returnTo} />
        <SubmitButton pendingLabel="Starting shift…" disabled={!types.some((type) => type.active)}>Start shift</SubmitButton>
      </form></div>}
      {shift && ["open", "finished", "closed", "closing_review"].includes(shift.status) && <table className={styles.report}>
        <thead><tr><th scope="col">Money type</th><th scope="col">Received from confirmer</th><th scope="col">Money left after shift</th><th scope="col"><span className="sr-only">Edit report</span></th></tr></thead>
        <tbody>{types.filter((type) => summary.some((entry) => entry.balance_type_id === type.id)).map((type) => {
          const report = reports.find((item) => item.balance_type_id === type.id);
          return <tr key={type.id}>
            <th scope="row"><span className={styles.type} data-type={type.name.trim().toLowerCase()}><span aria-hidden="true">{balanceCurrencySymbol(type.name) || type.name.charAt(0).toUpperCase()}</span>{type.name}</span></th>
            <CashierReportCells received={report?.received} remaining={report?.remaining} typeName={type.name} typeId={type.id} shiftId={shift.id} day={day} returnTo={returnTo} editable={shift.status === "open" || (canEditFinished && !!report)} />
          </tr>;
        })}</tbody>
      </table>}
      {shift?.status === "open" && <div className={styles.heading}><form action={finishSimpleCashierShift} className="simple-finish-form"><input type="hidden" name="shift_id" value={shift.id} /><input type="hidden" name="return_to" value={returnTo} /><p className="tiny">Save the received and remaining amount for each money type before finishing your shift.</p><SubmitButton pendingLabel="Finishing shift…" disabled={!summary.length || summary.some((entry) => !reports.some((report) => report.balance_type_id === entry.balance_type_id))}>Finish shift</SubmitButton></form></div>}
      {shift && ["finished", "closed", "closing_review"].includes(shift.status) && <p className={styles.empty}>This shift report has been submitted.</p>}
      {shift && shift.status === "handover_review" && <Empty text="This older shift needs an admin to complete its setup." />}
    </section>
  </div>;
}
