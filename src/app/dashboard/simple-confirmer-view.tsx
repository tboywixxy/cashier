import { recordAllocation } from "@/app/actions";
import { AllocationRequestId } from "@/components/allocation-request-id";
import { DashboardTabs } from "@/components/dashboard-tabs";
import { Badge } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { AmountInput } from "@/components/amount-input";
import { ReportCells, SentAmountCell } from "./inline-money-edit";
import styles from "./confirmer.module.css";
import { businessToday, currentShiftPeriod, shiftDisplayLabel, type ShiftPeriod } from "@/lib/format";
import { balanceCurrencySymbol, formatBalanceAmount } from "@/lib/amount-format";
import { decimal } from "@/lib/admin-reconciliation";
import { cents } from "@/lib/money.mjs";
import { latestTransferCorrections } from "@/lib/latest-transfer-corrections";
import type { Actor } from "@/lib/auth";
import type { createClient } from "@/lib/supabase/server";
import type { Company } from "./views";

type Client = Awaited<ReturnType<typeof createClient>>;
type Type = { id: string; name: string; active: boolean };
type Person = { id: string; full_name: string; role: string; active: boolean };
type Entry = { id: string; balance_type_id: string; amount: string; created_at: string; business_date: string; cashier_id?: string; device_shift_id?: string | null };

export async function SimpleConfirmerView({ supabase, actor, company, date, shift, deviceId }: { supabase: Client; actor: Actor; company: Company; date?: string; shift?: string; deviceId?: string }) {
  const today = businessToday(company.timezone);
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today;
  const isToday = day === today;
  const assignedPeriodResult = await supabase.from("confirmer_shift_assignments").select("period").eq("confirmer_id", actor.id);
  if (assignedPeriodResult.error) throw assignedPeriodResult.error;
  const allowedPeriods = (assignedPeriodResult.data ?? []).length ? (assignedPeriodResult.data ?? []).map(item => item.period).filter((period): period is ShiftPeriod => period === "morning" || period === "night") : ["morning", "night"] as ShiftPeriod[];
  const requestedShift: ShiftPeriod = shift === "morning" || shift === "night" ? shift : currentShiftPeriod(company.timezone);
  const activeShift: ShiftPeriod = allowedPeriods.includes(requestedShift) ? requestedShift : allowedPeriods[0];
  const [typeResult, staffResult, assignmentResult, deviceResult, allocationResult, shiftResult, reportResult] = await Promise.all([
    supabase.from("balance_types").select("id,name,active").eq("company_id", actor.company_id).order("name"),
    supabase.from("profiles").select("id,full_name,role,active").eq("company_id", actor.company_id),
    supabase.from("device_shift_assignments").select("id,device_id,cashier_id,period").eq("company_id", actor.company_id),
    supabase.from("devices").select("id,name,active").eq("company_id", actor.company_id),
    supabase.from("allocations_app").select("id,balance_type_id,amount,created_at,business_date,cashier_id,device_shift_id").eq("created_by", actor.id).eq("business_date", day).order("created_at", { ascending: false }).limit(100),
    supabase.from("device_shifts").select("id,device_id,period").eq("company_id", actor.company_id).eq("business_date", day),
    supabase.rpc("staff_daily_money_summary", { p_date: day, p_shift: null }),
  ]);
  for (const result of [typeResult, staffResult, assignmentResult, deviceResult, allocationResult, shiftResult, reportResult]) if (result.error) throw result.error;
  const types = ((typeResult.data ?? []) as Type[]).filter((type) => type.active);
  const staff = (staffResult.data ?? []) as Person[];
  const devices = (deviceResult.data ?? []) as { id: string; name: string; active: boolean }[];
  const dayShifts = (shiftResult.data ?? []) as { id: string; device_id: string; period: string }[];
  const shiftPeriodOf = (shiftId?: string | null) => dayShifts.find((item) => item.id === shiftId)?.period ?? "morning";
  const allAssignments = ((assignmentResult.data ?? []) as { id: string; device_id: string; cashier_id: string; period: string }[]).filter((item) => devices.some((device) => device.id === item.device_id && device.active) && staff.some((person) => person.id === item.cashier_id && person.role === "cashier" && person.active));
  const shiftAssignments = allAssignments.filter((item) => item.period === activeShift && item.device_id === deviceId);
  const reports = (reportResult.data ?? []) as { actor_id: string; shift_id: string | null; period: string; balance_type_id: string; opening: string | null; received: string; remaining: string }[];
  const allAllocations = ((allocationResult.data ?? []) as Entry[]).filter((item) => types.some((type) => type.id === item.balance_type_id));
  const shiftAllocations = allAllocations.filter((item) => shiftPeriodOf(item.device_shift_id) === activeShift);
  const allocations = deviceId
    ? shiftAllocations.filter((item) => dayShifts.some((shift) => shift.id === item.device_shift_id && shift.device_id === deviceId))
    : [];
  const corrections = await latestTransferCorrections(supabase, shiftAllocations.map((item) => item.id));
  const effectiveAmount = (item: Entry) => corrections.get(item.id) ?? item.amount;
  const typeName = (id: string) => types.find((type) => type.id === id)?.name ?? "Balance";
  const personName = (id?: string) => staff.find((person) => person.id === id)?.full_name ?? "Cashier";
  const deviceName = (id?: string | null) => devices.find((device) => device.id === id)?.name;
  const activeShiftLabel = shiftDisplayLabel(activeShift, true);
  const daily = types.map((type) => ({
    type,
    report: reports.find((item) => item.actor_id === actor.id && item.shift_id === null && (item.period ?? "morning") === activeShift && item.balance_type_id === type.id),
  }));
  const saved = daily.filter(({ report }) => report).length;

  if (!types.length) {
    return <div className="grid"><p className="span12 muted">Ask your admin to add a money type.</p></div>;
  }

  const assignment = shiftAssignments[0];
  const missingTypes = assignment ? types.filter((type) => !allocations.some((entry) => entry.balance_type_id === type.id)) : [];

  return (
    <div key={`${day}:${activeShift}:${deviceId ?? "boss"}`} className="grid simple-workspace">
      <DashboardTabs
        label="Shift"
        active={activeShift}
        items={[
          { key: "morning", label: "Morning (8am–5pm)", href: deviceId ? `/dashboard?device=${deviceId}&shift=morning` : "/dashboard?shift=morning" },
          { key: "night", label: "Night (5pm–8am)", href: deviceId ? `/dashboard?device=${deviceId}&shift=night` : "/dashboard?shift=night" },
        ].filter(item => allowedPeriods.includes(item.key as ShiftPeriod))}
      />
      {!deviceId && <section className={styles.panel} aria-label="My money report">
        <div className={styles.heading}>
          <h2>My money report · {activeShiftLabel}</h2>
          <div className={styles.progress}>
            <progress value={saved} max={daily.length} aria-label="Reports saved" />
            {saved} of {daily.length} reported
          </div>
        </div>
        {!isToday && <p className={styles.empty}>{day > today ? `Viewing ${day}. You can't edit a future date.` : `Viewing ${day}. Past records are read-only — contact your admin if an update is needed.`}</p>}
        <div className={styles.tableScroll}><table className={styles.report}>
          <thead>
            <tr>
              <th scope="col">Money type</th>
              <th scope="col">Opening balance</th>
              <th scope="col">Received from boss</th>
              <th scope="col">Sent to cashiers</th>
              <th scope="col">Closing balance</th>
              <th scope="col"><span className="sr-only">Report</span></th>
            </tr>
          </thead>
          <tbody>
            {daily.map(({ type, report }) => {
              const symbol = balanceCurrencySymbol(type.name) || type.name.charAt(0).toUpperCase();
              const sentCents = shiftAllocations
                .filter((item) => item.balance_type_id === type.id)
                .reduce((total, item) => total + cents(effectiveAmount(item)), BigInt(0));
              const sentToCashiers = formatBalanceAmount(decimal(sentCents), type.name);
              return (
                <tr key={type.id}>
                  <th scope="row">
                    <span className={styles.type} data-type={type.name.trim().toLowerCase()}>
                      <span aria-hidden="true">{symbol}</span>{type.name}
                    </span>
                  </th>
                  <ReportCells openingBalance={report?.opening} amountReceived={report?.received} sentToCashiers={sentToCashiers} amountLeft={report?.remaining} typeName={type.name} typeId={type.id} day={day} shift={activeShift} saved={!!report} editable={isToday} />
                </tr>
              );
            })}
          </tbody>
        </table></div>
      </section>}
      {deviceId && <section className={styles.panel} aria-label="Reported sent to cashiers">
        <div className={styles.heading}><h2>{deviceName(deviceId)} · {activeShiftLabel}</h2></div>
        {!isToday && <p className={styles.empty}>{day > today ? `Viewing ${day}. You can't edit a future date.` : `Viewing ${day}. Past records are read-only — contact your admin if an update is needed.`}</p>}
        {(allocations.length || (isToday && missingTypes.length)) ? <div className={styles.tableScroll}><table className={styles.totals}>
          <thead><tr><th scope="col">Cashier</th><th scope="col">Shift</th><th scope="col">Money type</th><th scope="col">Reported sent</th></tr></thead>
          <tbody>{allocations.map((item) => {
            const name = typeName(item.balance_type_id);
            const period = shiftPeriodOf(item.device_shift_id);
            return <tr key={item.id}>
              <td data-label="Cashier">{personName(item.cashier_id)}{deviceName(dayShifts.find((shift) => shift.id === item.device_shift_id)?.device_id) ? <span className="tiny"> · {deviceName(dayShifts.find((shift) => shift.id === item.device_shift_id)?.device_id)}</span> : null}</td>
              <td className={styles.shiftCell}><Badge tone={period === "morning" ? "warn" : "neutral"}>{shiftDisplayLabel(period)}</Badge></td>
              <td data-label="Money type">{name}</td>
              <SentAmountCell id={item.id} amount={effectiveAmount(item)} typeName={name} day={day} shift={activeShift} deviceId={deviceId} editable={isToday} />
            </tr>;
          })}{isToday && missingTypes.map((type) => <tr key={`new-${type.id}`}>
            <td data-label="Cashier">{personName(assignment.cashier_id)}</td>
            <td className={styles.shiftCell}><Badge tone={activeShift === "morning" ? "warn" : "neutral"}>{shiftDisplayLabel(activeShift)}</Badge></td>
            <td data-label="Money type">{type.name}</td>
            <td data-label="Reported sent"><form action={recordAllocation} className={styles.inlineEdit} data-managed-submit>
              <input type="hidden" name="return_to" value={`/dashboard?device=${deviceId}&shift=${activeShift}`} />
              <input type="hidden" name="business_date" value={day} />
              <input type="hidden" name="device_shift_assignment_id" value={assignment.id} />
              <input type="hidden" name="balance_type_id" value={type.id} />
              <AllocationRequestId actorId={actor.id} date={day} scope={`${activeShift}:${deviceId}:${type.id}`} />
              <label className="sr-only" htmlFor={`new-${type.id}`}>Reported sent ({balanceCurrencySymbol(type.name)})</label>
              <AmountInput id={`new-${type.id}`} name="amount" min="0.01" required placeholder="0" />
              <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
            </form></td>
          </tr>)}</tbody>
        </table></div> : <p className={styles.empty}>{assignment ? "No amounts reported for this shift." : "No cashier is assigned to this device for this shift."}</p>}
      </section>}
    </div>
  );
}
