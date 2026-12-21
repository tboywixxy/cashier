import { startOpenCashierShift, finishSimpleCashierShift } from "@/app/actions";
import { SubmitButton } from "@/components/submit-button";
import { Empty } from "@/components/ui";
import { CashierShiftSelector } from "@/components/cashier-shift-selector";
import { balanceCurrencySymbol } from "@/lib/amount-format";
import { businessToday, currentShiftPeriod, shiftDisplayLabel } from "@/lib/format";
import { CashierReportCells } from "./cashier-report-cells";
import styles from "./confirmer.module.css";
import type { Actor } from "@/lib/auth";
import type { createClient } from "@/lib/supabase/server";
import type { Company } from "./views";

type Client = Awaited<ReturnType<typeof createClient>>;
type Shift = { id: string; device_id: string; period: string; status: string; business_date: string };
type Type = { id: string; name: string; active: boolean };
type Summary = { balance_type_id: string; opening: string; received: string; last_wallet: string | null; cashier_entered: boolean };

export async function SimpleCashierView({ supabase, actor, company, date, shiftId, deviceId, period }: { supabase: Client; actor: Actor; company: Company; date?: string; assignmentId?: string; shiftId?: string; deviceId?: string; period?: string }) {
  const today = businessToday(company.timezone);
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today;
  const isToday = day === today;
  const [shiftResult, typeResult, deviceResult] = await Promise.all([
    supabase.from("device_shifts").select("id,device_id,period,status,business_date").eq("cashier_id", actor.id).eq("business_date", day),
    supabase.from("balance_types").select("id,name,active").eq("company_id", actor.company_id).order("name"),
    supabase.from("devices").select("id,name,active").eq("company_id", actor.company_id).order("name"),
  ]);
  for (const result of [shiftResult, typeResult, deviceResult]) if (result.error) throw result.error;
  const shifts = (shiftResult.data ?? []) as Shift[];
  const allDevices = (deviceResult.data ?? []) as { id: string; name: string; active: boolean }[];
  const activeDevices = allDevices.filter((item) => item.active);
  const types = (typeResult.data ?? []) as Type[];

  const requestedShift = shiftId ? shifts.find((item) => item.id === shiftId) : undefined;
  const selectedDeviceId = requestedShift?.device_id
    ?? (deviceId && allDevices.some((item) => item.id === deviceId) ? deviceId : undefined)
    ?? shifts[0]?.device_id
    ?? activeDevices[0]?.id;
  const activePeriod = requestedShift?.period
    ?? (period === "morning" || period === "night" ? period : undefined)
    ?? shifts.find((item) => item.device_id === selectedDeviceId)?.period
    ?? currentShiftPeriod(company.timezone);

  const shift = requestedShift
    ?? shifts.find((item) => item.device_id === selectedDeviceId && item.period === activePeriod);
  const device = allDevices.find((item) => item.id === selectedDeviceId);
  const returnTo = selectedDeviceId ? `/dashboard?device=${selectedDeviceId}&shift=${activePeriod}` : "/dashboard";

  const [summaryResult, reportResult, nextShiftResult] = await Promise.all([
    shift ? supabase.rpc("simple_cashier_wallet_summary", { p_date: day, p_shift: shift.id }) : Promise.resolve({ data: [], error: null }),
    shift ? supabase.rpc("staff_daily_money_summary", { p_date: day, p_shift: shift.id }) : Promise.resolve({ data: [], error: null }),
    shift?.status === "finished" ? supabase.from("device_shifts").select("id").eq("previous_shift_id", shift.id).limit(1) : Promise.resolve({ data: [], error: null }),
  ]);
  if (summaryResult.error) throw summaryResult.error;
  if (reportResult.error) throw reportResult.error;
  if (nextShiftResult.error) throw nextShiftResult.error;
  const canEditFinished = shift?.status === "finished" && !nextShiftResult.data?.length;
  const reports = (reportResult.data ?? []) as { balance_type_id: string; opening: string | null; received: string; spent: string | null; remaining: string }[];
  const summary = ((summaryResult.data ?? []) as Summary[]).filter((entry) => types.some((type) => type.id === entry.balance_type_id));

  return <div className="grid simple-workspace">
    {selectedDeviceId && activeDevices.length > 0 && (
      <CashierShiftSelector devices={activeDevices} selectedDeviceId={selectedDeviceId} selectedPeriod={activePeriod} />
    )}
    <section className={styles.panel} aria-label="My shift report">
      <div className={styles.heading}><h2>{device?.name ?? "Select a device"} · {shiftDisplayLabel(activePeriod, true)}</h2></div>
      {!isToday && <p className={styles.empty}>{day > today ? `Viewing ${day}. You can't edit a future date.` : `Viewing ${day}. Past records are read-only — contact your admin if an update is needed.`}</p>}
      {!activeDevices.length && <Empty text="No active devices are set up yet. Ask your admin to add a device." />}
      {isToday && selectedDeviceId && (!shift || shift.status === "assigned") && <div className={styles.heading}><form action={startOpenCashierShift} className="simple-transfer-form" data-managed-submit>
        <input type="hidden" name="device_id" value={selectedDeviceId} /><input type="hidden" name="period" value={activePeriod} /><input type="hidden" name="business_date" value={day} /><input type="hidden" name="return_to" value={returnTo} />
        <SubmitButton pendingLabel="Starting shift…" disabled={!types.some((type) => type.active)}>Start shift on {device?.name ?? "device"}</SubmitButton>
      </form></div>}
      {!isToday && selectedDeviceId && !shift && <Empty text="You did not record a shift on this device and period for this date." />}
      {shift && ["open", "finished", "closed", "closing_review"].includes(shift.status) && <div className={styles.tableScroll}><table className={styles.report}>
        <thead><tr><th scope="col">Money type</th><th scope="col">Opening balance</th><th scope="col">Received from confirmer</th><th scope="col">Money spent</th><th scope="col">Closing balance</th><th scope="col"><span className="sr-only">Edit report</span></th></tr></thead>
        <tbody>{types.filter((type) => summary.some((entry) => entry.balance_type_id === type.id)).map((type) => {
          const report = reports.find((item) => item.balance_type_id === type.id);
          return <tr key={type.id}>
            <th scope="row"><span className={styles.type} data-type={type.name.trim().toLowerCase()}><span aria-hidden="true">{balanceCurrencySymbol(type.name) || type.name.charAt(0).toUpperCase()}</span>{type.name}</span></th>
            <CashierReportCells opening={report?.opening} received={report?.received} spent={report?.spent} remaining={report?.remaining} typeName={type.name} typeId={type.id} shiftId={shift.id} day={day} returnTo={returnTo} editable={isToday && (shift.status === "open" || (canEditFinished && !!report))} />
          </tr>;
        })}</tbody>
      </table></div>}
      {isToday && shift?.status === "open" && <div className={styles.heading}><form action={finishSimpleCashierShift} className="simple-finish-form"><input type="hidden" name="shift_id" value={shift.id} /><input type="hidden" name="return_to" value={returnTo} /><p className="tiny">Save the opening balance, received, spent, and closing balance for each money type before finishing your shift.</p><SubmitButton pendingLabel="Finishing shift…" disabled={!summary.length || summary.some((entry) => !reports.some((report) => report.balance_type_id === entry.balance_type_id))}>Finish shift</SubmitButton></form></div>}
      {shift && ["finished", "closed", "closing_review"].includes(shift.status) && <p className={styles.empty}>This shift report has been submitted.</p>}
      {shift && shift.status === "handover_review" && <Empty text="This older shift needs an admin to complete its setup." />}
    </section>
  </div>;
}
