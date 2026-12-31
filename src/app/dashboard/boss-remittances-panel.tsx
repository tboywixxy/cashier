import { Card } from "@/components/ui";
import { DashboardTabs } from "@/components/dashboard-tabs";
import { formatBalanceAmount } from "@/lib/amount-format";
import { decimal } from "@/lib/admin-reconciliation";
import { REMITTANCE_SLOTS, type BossRemittanceRow as BossRemittanceRecord } from "@/lib/boss-remittances";
import { businessToday, displayTime, subscriptionActive } from "@/lib/format";
import { cents } from "@/lib/money.mjs";
import type { Actor } from "@/lib/auth";
import type { createClient } from "@/lib/supabase/server";
import { BossRemittanceRow } from "./boss-remittance-row";
import { ClearRecordsButton } from "@/components/clear-records-button";
import type { ReportClearTarget } from "@/lib/report-clear";
import type { Company } from "./views";

type Client = Awaited<ReturnType<typeof createClient>>;

export async function BossRemittancesView({
  supabase,
  actor,
  company,
  mode,
  date,
  tab,
}: {
  supabase: Client;
  actor: Actor;
  company: Company;
  mode: "telecel" | "customer-care";
  date?: string;
  tab?: string;
}) {
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : businessToday(company.timezone);
  const reporterRole = mode === "telecel" ? "confirmer" : "customer_care";
  const channel = mode === "telecel" ? "telecel" : "mtn";
  const editable = subscriptionActive(company);

  const result = await supabase
    .from("boss_remittance_reports_app")
    .select("id,actor_id,reporter_role,channel,business_date,period,report_slot,slot_seat,staff_name,amount,notes,created_at,updated_at")
    .eq("company_id", actor.company_id)
    .eq("business_date", day)
    .eq("reporter_role", reporterRole)
    .eq("channel", channel)
    .order("slot_seat", { ascending: true });

  const rows = result.error ? [] : ((result.data ?? []) as BossRemittanceRecord[]);
  const clearTargets = (records: BossRemittanceRecord[]) => [...new Map(records.map(row => [
    `${row.actor_id}:${row.period}:${row.slot_seat}`,
    { stage: mode, day, period: row.period, personId: row.actor_id, seat: row.slot_seat,
      label: `${row.staff_name}${mode === "customer-care" ? ` · Customer Care ${row.slot_seat}` : ""} · ${row.period === "morning" ? "Morning" : "Night"}`,
    } satisfies ReportClearTarget,
  ])).values()];

  if (mode === "telecel") {
    const telecelTotalCents = REMITTANCE_SLOTS.reduce((sum, slot) => {
      const match = rows.find((row) => row.report_slot === slot.value);
      return match ? sum + cents(match.amount) : sum;
    }, BigInt(0));
    const returnTo = `/dashboard/telecel?date=${day}`;

    return (
      <div className="grid simple-workspace">
        <div className="admin-report-toolbar span12">
          <form action="/dashboard/telecel" className="admin-date-form">
            <label>
              Business date <input type="date" name="date" defaultValue={day} required />
            </label>
            <button className="btn secondary">View</button>
          </form>
          <ClearRecordsButton targets={clearTargets(rows)} />
        </div>

        <Card
          title="Confirmer Telecel sent to boss"
          description="Telecel amounts reported by confirmers at 12pm, 5pm, and 5am."
        >
          <div className="tablewrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Confirmer</th>
                  <th scope="col">Telecel sent</th>
                  <th scope="col">Submitted</th>
                  <th scope="col"><span className="sr-only">Edit</span></th>
                </tr>
              </thead>
              <tbody>
                {REMITTANCE_SLOTS.map((slot) => {
                  const entry = rows.find((row) => row.report_slot === slot.value);
                  return (
                    <BossRemittanceRow
                      key={slot.value}
                      mode="telecel"
                      day={day}
                      slot={slot.value}
                      slotDisplay={slot.shortLabel.toUpperCase()}
                      seat={1}
                      staffName={entry?.staff_name}
                      amountRaw={entry?.amount}
                      submittedDisplay={
                        entry
                          ? displayTime(entry.updated_at || entry.created_at, company.timezone)
                          : undefined
                      }
                      returnTo={returnTo}
                      editable={editable}
                    />
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={2}>Total Telecel sent</th>
                  <td colSpan={3}>
                    <strong>{formatBalanceAmount(decimal(telecelTotalCents), "telecel")}</strong>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
      </div>
    );
  }

  const activeSeat: 1 | 2 = tab === "2" ? 2 : 1;
  const seatRows = rows.filter((row) => row.slot_seat === activeSeat);
  const seatTotalCents = REMITTANCE_SLOTS.reduce((sum, slot) => {
    const match = seatRows.find((row) => row.report_slot === slot.value);
    return match ? sum + cents(match.amount) : sum;
  }, BigInt(0));
  const returnTo = `/dashboard/customer-care?tab=${activeSeat}&date=${day}`;

  return (
    <div className="grid simple-workspace">
      <div className="admin-report-toolbar span12">
        <form action="/dashboard/customer-care" className="admin-date-form">
          <input type="hidden" name="tab" value={String(activeSeat)} />
          <label>
            Business date <input type="date" name="date" defaultValue={day} required />
          </label>
          <button className="btn secondary">View</button>
        </form>
        <ClearRecordsButton targets={clearTargets(seatRows)} />
      </div>

      <DashboardTabs
        label="Customer Care staff"
        active={String(activeSeat)}
        items={[
          { key: "1", label: "Customer Care 1", href: `/dashboard/customer-care?tab=1&date=${day}` },
          { key: "2", label: "Customer Care 2", href: `/dashboard/customer-care?tab=2&date=${day}` },
        ]}
      />

      <Card
        title={`Customer Care ${activeSeat} · MTN sent to boss`}
        description="MTN amounts reported to the boss at 12pm, 5pm, and 5am."
      >
        <div className="tablewrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Customer Care {activeSeat}</th>
                <th scope="col">MTN sent</th>
                <th scope="col">Submitted</th>
                <th scope="col"><span className="sr-only">Edit</span></th>
              </tr>
            </thead>
            <tbody>
              {REMITTANCE_SLOTS.map((slot) => {
                const entry = seatRows.find((row) => row.report_slot === slot.value);
                return (
                  <BossRemittanceRow
                    key={`${slot.value}:${activeSeat}`}
                    mode="customer-care"
                    day={day}
                    slot={slot.value}
                    slotDisplay={slot.shortLabel.toUpperCase()}
                    seat={activeSeat}
                    staffName={entry?.staff_name}
                    amountRaw={entry?.amount}
                    submittedDisplay={
                      entry
                        ? displayTime(entry.updated_at || entry.created_at, company.timezone)
                        : undefined
                    }
                    returnTo={returnTo}
                    editable={editable}
                  />
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={2}>Total MTN sent (Customer Care {activeSeat})</th>
                <td colSpan={3}>
                  <strong>{formatBalanceAmount(decimal(seatTotalCents), "mtn")}</strong>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </Card>
    </div>
  );
}
