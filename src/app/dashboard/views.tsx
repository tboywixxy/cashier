import Link from "next/link";
import {
  ArrowRight,
  CircleAlert,
  ClipboardCheck,
  Search,
  UsersRound,
} from "lucide-react";
import {
  addBalanceType,
  changeSubscription,
  correctInitialBalance,
  createCompany,
  recordAllocation,
  recordFunding,
  reviewTransferProblem,
  setInitialBalance,
  setReconciliationExclusion,
  setTimezone,
  toggleBalanceType,
  toggleStaff,
  uploadCompanyLogo,
} from "@/app/actions";
import {
  Badge,
  Card,
  Empty,
  ExportLinks,
  Field,
  Select,
} from "@/components/ui";
import {
  businessToday,
  displayDate,
  displayTime,
  subscriptionActive,
  transferTimeIssue,
} from "@/lib/format";
import type { Actor } from "@/lib/auth";
import type { AdminSection } from "./screen";
import { createClient } from "@/lib/supabase/server";
import { cents, sameAmount } from "@/lib/money.mjs";
import { ConfirmForm } from "@/components/confirm-form";
import { AllocationAmountFields } from "@/components/allocation-amount-fields";
import { CashierCurrentShift } from "./cashier-current-shift";
import { ShiftsView } from "./shifts-view";
import { TransferResponse } from "@/components/transfer-response";
import { transferEvents, transferState } from "@/lib/transfer-state";
import { DailyReportForm } from "@/components/daily-report-form";
import { CashierReportsList, type CashierReportItem } from "@/components/cashier-reports-list";
import { TransferHistoryList, type TransferHistoryItem } from "@/components/transfer-history-list";
import { transferDirection, transferMatchesDirection } from "@/lib/admin-transfer-filter.mjs";
import { AllocationHistoryList, type AllocationHistoryItem } from "@/components/allocation-history-list";
import { SubmitButton } from "@/components/submit-button";
import { DashboardTabs } from "@/components/dashboard-tabs";
import { InviteStaffForm } from "@/components/invite-staff-form";
import { AmountCorrectionForm } from "@/components/amount-correction-form";
import { formatAmount } from "@/lib/amount-format";

type Client = Awaited<ReturnType<typeof createClient>>;
export type Company = {
  id: string;
  name: string;
  contact_email: string;
  timezone: string;
  subscription_status: string;
  subscription_starts_on: string | null;
  subscription_ends_on: string | null;
  internal_notes: string;
  logo_path?: string | null;
};
type Staff = {
  id: string;
  company_id: string | null;
  full_name: string;
  email: string;
  role: string;
  active: boolean;
  last_seen_at: string | null;
};
type BalanceType = { id: string; name: string; active: boolean };
type Entry = {
  id: string;
  company_id: string;
  business_date: string;
  balance_type_id: string;
  amount: string;
  reference: string;
  notes: string;
  created_at: string;
  sent_at?: string;
  created_by: string;
  confirmer_id?: string;
  cashier_id?: string;
  funding_id?: string;
  device_shift_id?: string;
};
type Ack = {
  id: string;
  allocation_id: string;
  cashier_id: string;
  status: string;
  note: string;
  created_at: string;
};
type Report = {
  id: string;
  cashier_id: string;
  business_date: string;
  period: string;
  notes: string;
  submitted_at: string;
};
type Line = {
  id: string;
  report_id: string;
  balance_type_id: string;
  amount: string;
};
type BalanceSnapshot = {
  id: string;
  confirmer_id: string;
  business_date: string;
  period: string;
  kind: string;
  balance_type_id: string;
  amount: string;
  notes: string;
  created_at: string;
};
type Correction = {
  id: string;
  target_kind: string;
  target_id: string;
  original_amount: string;
  corrected_amount: string;
  reason: string;
  author_id: string;
  author_name: string;
  author_role: string;
  created_at: string;
};
const rows = <T,>(data: T[] | null) => data ?? [];
const nameOf = (list: Staff[], id?: string) =>
  list.find((item) => item.id === id)?.full_name ?? "—";
const typeOf = (list: BalanceType[], id: string) =>
  list.find((item) => item.id === id)?.name ?? "Unknown";
const latest = (corrections: Correction[], kind: string, id: string) =>
  corrections.find((c) => c.target_kind === kind && c.target_id === id);
const money = formatAmount;
const sumAmounts = (values: string[]) => {
  const total = values.reduce((sum, value) => sum + cents(value), BigInt(0));
  const hundred = BigInt(100);
  return `${(total / hundred).toLocaleString("en-US")}.${(total % hundred).toString().padStart(2, "0")}`;
};

async function getCorrections(supabase: Client, ids: string[]) {
  if (!ids.length) return [] as Correction[];
  const { data, error } = await supabase
    .from("corrections_app")
    .select(
      "id,target_kind,target_id,original_amount,corrected_amount,reason,author_id,created_at,author_name,author_role",
    )
    .in("target_id", ids)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  if (error?.code === "42703") {
    const previous = await supabase
      .from("corrections_app")
      .select("id,target_kind,target_id,original_amount,corrected_amount,reason,author_id,created_at")
      .in("target_id", ids)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false });
    if (previous.error) throw previous.error;
    return rows(previous.data).map((item) => ({ ...item, author_name: "", author_role: "" })) as Correction[];
  }
  if (error) throw error;
  return rows(data) as Correction[];
}
async function getBalanceSnapshots(supabase: Client, companyId: string, date?: string) {
  let query = supabase.from("balance_snapshots_app").select("*").eq("company_id", companyId).order("business_date", { ascending: false }).order("created_at", { ascending: false });
  query = date ? query.eq("business_date", date) : query.limit(100);
  const { data, error } = await query;
  if (error?.code === "42P01" || error?.code === "PGRST205") return null;
  if (error) throw error;
  return rows(data) as BalanceSnapshot[];
}
function Correct({
  kind,
  entry,
  corrections,
  timezone,
  enabled,
  returnTo,
  availableAmount,
  responseId,
}: {
  kind: string;
  entry: { id: string; amount: string };
  corrections: Correction[];
  timezone: string;
  enabled: boolean;
  returnTo?: string;
  availableAmount?: string | null;
  responseId?: string;
}) {
  const history = corrections.filter(
    (c) => c.target_kind === kind && c.target_id === entry.id,
  );
  const current = history[0]?.corrected_amount ?? entry.amount;
  const correctionLimit = kind === "allocation" && availableAmount !== undefined && availableAmount !== null
    ? sumAmounts([availableAmount, current])
    : null;
  return (
    <div className="stack" style={{ gap: 4 }}>
      <strong>{money(current)}</strong>
      {history.length > 0 && (
        <details>
          <summary className="tiny">
            {history.length} correction{history.length > 1 ? "s" : ""} ·
            original {money(entry.amount)}
          </summary>
          <div className="tiny">
            {history.map((c) => (
              <p key={c.id}>
                {money(c.original_amount)} → {money(c.corrected_amount)} ·{" "}
                {c.reason} · Edited by {c.author_name || "a team member"}{c.author_role ? ` (${c.author_role.replaceAll("_", " ")})` : ""} · {displayTime(c.created_at, timezone)}
              </p>
            ))}
          </div>
        </details>
      )}
      {enabled && (
        <details>
          <summary className="open-link">{responseId ? "Resolve reported problem" : "Edit amount and record reason"}</summary>
          <AmountCorrectionForm kind={kind} id={entry.id} current={current} max={correctionLimit?.replaceAll(",", "")} available={availableAmount} returnTo={returnTo} responseId={responseId} />
        </details>
      )}
    </div>
  );
}
function SubscriptionBadge({ company }: { company: Company }) {
  const active = subscriptionActive(company);
  return (
    <Badge tone={active ? "good" : "bad"}>
      {active ? company.subscription_status : "Access paused"}
    </Badge>
  );
}

export async function PlatformView({ supabase, tab }: { supabase: Client; tab: string }) {
  const { data, error } = await supabase
    .from("companies")
    .select(
      "id,name,contact_email,timezone,subscription_status,subscription_starts_on,subscription_ends_on,internal_notes",
    )
    .order("created_at", { ascending: false });
  if (error) throw error;
  const companies = rows(data) as Company[];
  const counts = await Promise.all(
    companies.map(async (c) => {
      const result = await supabase
        .from("profiles")
        .select("id", { count: "exact", head: true })
        .eq("company_id", c.id);
      if (result.error) throw result.error;
      return { id: c.id, count: result.count ?? 0 };
    }),
  );
  const count = (id: string) => counts.find((x) => x.id === id)?.count ?? 0;
  return (
    <div className="grid">
      {tab === "companies" && <Card
        title="Companies"
        description="Company and subscription details only"
        className="span12"
      >
        {companies.length ? (
          <div className="tablewrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Company</th>
                  <th>Contact</th>
                  <th>Staff</th>
                  <th>Subscription</th>
                  <th>Ends</th>
                </tr>
              </thead>
              <tbody>
                {companies.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <strong>{c.name}</strong>
                      <div className="tiny">{c.timezone}</div>
                    </td>
                    <td>{c.contact_email}</td>
                    <td>{count(c.id)}</td>
                    <td>
                      <SubscriptionBadge company={c} />
                    </td>
                    <td>
                      {c.subscription_ends_on
                        ? displayDate(c.subscription_ends_on)
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty text="No companies yet. Create the first one using the form." />
        )}
      </Card>}
      {tab === "create" && <Card
        title="Create company"
        description="An invitation is sent to the first company admin."
        className="span12"
      >
        <form action={createCompany} className="stack">
          <Field label="Company name" name="name" required />
          <Field
            label="Contact email"
            name="contact_email"
            type="email"
            required
          />
          <Field label="First admin name" name="admin_name" required />
          <Field
            label="First admin email"
            name="admin_email"
            type="email"
            required
          />
          <div className="fields">
            <Field
              label="Starts"
              name="starts_on"
              type="date"
              required
              defaultValue={businessToday("UTC")}
            />
            <Field label="Ends" name="ends_on" type="date" required />
          </div>
          <div>
            <label htmlFor="internal_notes">Internal notes</label>
            <textarea
              id="internal_notes"
              name="internal_notes"
              maxLength={2000}
            />
          </div>
          <button className="btn">Create and invite</button>
        </form>
      </Card>}
      {tab === "subscriptions" && <Card
        title="Subscription controls"
        description="Changes are logged with your account and timestamp."
        className="span12"
      >
        {companies.length ? (
          <div className="grid">
            {companies.map((c) => (
              <form
                key={c.id}
                action={changeSubscription}
                className="card span6"
                style={{ boxShadow: "none" }}
              >
                <h2>{c.name}</h2>
                <p className="tiny">
                  {c.internal_notes || "No internal notes"}
                </p>
                <input type="hidden" name="company_id" value={c.id} />
                <div className="fields">
                  <Select
                    label="Status"
                    name="status"
                    defaultValue={c.subscription_status}
                    options={["trial", "active", "suspended", "expired"].map(
                      (x) => ({ value: x, label: x }),
                    )}
                  />
                  <Field
                    label="Starts"
                    name="starts_on"
                    type="date"
                    required
                    defaultValue={c.subscription_starts_on ?? ""}
                  />
                  <Field
                    label="Ends"
                    name="ends_on"
                    type="date"
                    required
                    defaultValue={c.subscription_ends_on ?? ""}
                  />
                  <Field
                    label="Change note"
                    name="note"
                    placeholder="Reason for change"
                  />
                </div>
                <button className="btn" style={{ marginTop: 12 }}>
                  Save subscription
                </button>
              </form>
            ))}
          </div>
        ) : (
          <Empty text="Create a company to manage subscriptions." />
        )}
      </Card>}
    </div>
  );
}

export async function PlatformEvents({ supabase }: { supabase: Client }) {
  const [{ data: events, error }, { data: companies }, { data: staff }] =
    await Promise.all([
      supabase
        .from("subscription_events")
        .select(
          "company_id,actor_id,old_status,new_status,old_ends_on,new_ends_on,note,occurred_at",
        )
        .order("occurred_at", { ascending: false })
        .limit(30),
      supabase.from("companies").select("id,name"),
      supabase
        .from("profiles")
        .select("id,full_name")
        .eq("role", "platform_admin"),
    ]);
  if (error) throw error;
  return (
    <div className="grid">
      <Card
        title="Subscription history"
        description="Most recent 30 changes, with author and timestamp."
        className="span12"
      >
        {events?.length ? (
          <div className="tablewrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Company</th>
                  <th>Change</th>
                  <th>End date</th>
                  <th>Author</th>
                  <th>When</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={`${event.company_id}-${event.occurred_at}`}>
                    <td>
                      {companies?.find((c) => c.id === event.company_id)
                        ?.name ?? "—"}
                    </td>
                    <td>
                      {event.old_status} → {event.new_status}
                    </td>
                    <td>{event.new_ends_on ?? "—"}</td>
                    <td>
                      {staff?.find((s) => s.id === event.actor_id)?.full_name ??
                        "—"}
                    </td>
                    <td>{displayTime(event.occurred_at, "UTC")}</td>
                    <td>{event.note || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty text="No subscription changes yet." />
        )}
      </Card>
    </div>
  );
}

export async function AdminView({
  supabase,
  actor,
  company,
  section,
  date,
  cashierId,
  search,
  tab,
  shift,
  direction,
}: {
  supabase: Client;
  actor: Actor;
  company: Company | null;
  section: AdminSection;
  date?: string;
  cashierId?: string;
  search?: string;
  tab?: string;
  shift?: string;
  direction?: string;
}) {
  if (!company) return <Empty text="Company is unavailable." />;
  const logoReady = section === "settings" && Object.hasOwn(company, "logo_path");
  const selected = /^\d{4}-\d{2}-\d{2}$/.test(date ?? "")
    ? date!
    : businessToday(company.timezone);
  const selectedTab = section === "operations"
    ? (["shifts", "send", "transfers", "balances"].includes(tab ?? "") ? tab! : ["cashier-transfers", "allocations", "ledger", "receipts"].includes(tab ?? "") ? "transfers" : ["reconciliation", "movement"].includes(tab ?? "") ? "balances" : "shifts")
    : section === "team"
      ? (tab === "invite" ? "invite" : "members")
      : section === "settings"
        ? (["image", "types", "timezone", "exports"].includes(tab ?? "") ? tab! : "image")
        : section === "cashiers"
          ? (tab === "allocations" ? "allocations" : "reports")
          : "";
  const selectedDirection = transferDirection(tab, direction);
  const transferReturnTo = `/dashboard/operations?${new URLSearchParams({ date: selected, tab: "transfers", direction: selectedDirection, ...(search ? { q: search } : {}) }).toString()}`;
  const results = await Promise.all([
    supabase
      .from("profiles")
      .select("id,company_id,full_name,email,role,active,last_seen_at")
      .eq("company_id", actor.company_id)
      .order("full_name"),
    supabase
      .from("balance_types")
      .select("id,name,active")
      .eq("company_id", actor.company_id)
      .order("name"),
    section === "operations"
      ? supabase
          .from("fundings_app")
          .select("*")
          .eq("company_id", actor.company_id)
          .eq("business_date", selected)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    section === "operations"
      ? supabase
          .from("receipts_app")
          .select("*")
          .eq("company_id", actor.company_id)
          .eq("business_date", selected)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    section === "overview" || section === "cashiers" || section === "operations"
      ? supabase
          .from("allocations_app")
          .select("*")
          .eq("company_id", actor.company_id)
          .eq("business_date", selected)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    section === "overview" || section === "cashiers"
      ? supabase
          .from("daily_reports")
          .select("*")
          .eq("company_id", actor.company_id)
          .eq("business_date", selected)
      : Promise.resolve({ data: [], error: null }),
  ]);
  results.forEach((result) => {
    if (result.error) throw result.error;
  });
  const [
    { data: staffData },
    { data: typeData },
    { data: fundingData },
    { data: receiptData },
    { data: allocationData },
    { data: reportData },
  ] = results;
  const reportIds = rows(reportData as Report[] | null).map((r) => r.id),
    allocationIds = rows(allocationData as Entry[] | null).map((a) => a.id);
  const [ackResult, lineResult, snapshots] = await Promise.all([
    allocationIds.length
      ? supabase
          .from("acknowledgements")
          .select("*")
          .in("allocation_id", allocationIds)
      : Promise.resolve({ data: [] }),
    reportIds.length
      ? supabase.from("report_lines_app").select("*").in("report_id", reportIds)
      : Promise.resolve({ data: [] }),
    section === "operations"
      ? getBalanceSnapshots(supabase, actor.company_id!, selected)
      : Promise.resolve([]),
  ]);
  if ("error" in ackResult && ackResult.error) throw ackResult.error;
  if ("error" in lineResult && lineResult.error) throw lineResult.error;
  const ackData = ackResult.data,
    lineData = lineResult.data;
  const staff = rows(staffData) as Staff[],
    types = rows(typeData) as BalanceType[],
    fundings = rows(fundingData as Entry[] | null),
    receipts = rows(receiptData as Entry[] | null),
    allocations = rows(allocationData as Entry[] | null),
    acks = rows<unknown>(ackData) as Ack[],
    reports = rows(reportData as Report[] | null),
    lines = rows<unknown>(lineData) as Line[];
  const dayLines = lines.filter((l) =>
    reports.some((r) => r.id === l.report_id),
  );
  const adminTransferEvents = (section === "overview" || section === "cashiers" || (section === "operations" && ["transfers", "cashier-transfers", "balances", "send"].includes(selectedTab))) ? await transferEvents(supabase, fundings.map((item) => item.id), allocations.map((item) => item.id)) : { events: [], reviews: [] };
  const ledgerReceiptResult = section === "operations" && ["transfers", "balances", "send"].includes(selectedTab) && fundings.length ? await supabase.from("receipts_app").select("*").in("funding_id", fundings.map((item) => item.id)) : { data: [], error: null };
  if (ledgerReceiptResult.error) throw ledgerReceiptResult.error;
  const ledgerReceipts = (ledgerReceiptResult.data ?? []) as Entry[];
  const linkedShiftIds = allocations.flatMap((entry) => entry.device_shift_id ? [entry.device_shift_id] : []);
  const ledgerShiftResult = section === "operations" && ["transfers", "cashier-transfers"].includes(selectedTab) && linkedShiftIds.length ? await supabase.from("device_shifts").select("id,device_id").in("id", linkedShiftIds) : { data: [], error: null };
  if (ledgerShiftResult.error) throw ledgerShiftResult.error;
  const ledgerShifts = (ledgerShiftResult.data ?? []) as { id: string; device_id: string }[];
  const ledgerDeviceResult = ledgerShifts.length ? await supabase.from("devices").select("id,name").in("id", ledgerShifts.map((item) => item.device_id)) : { data: [], error: null };
  if (ledgerDeviceResult.error) throw ledgerDeviceResult.error;
  const ledgerDevices = (ledgerDeviceResult.data ?? []) as { id: string; name: string }[];

  const corrections = await getCorrections(
    supabase,
    [...fundings, ...receipts, ...ledgerReceipts, ...allocations, ...dayLines, ...(snapshots ?? [])].map((x) => x.id),
  );
  const ledgerResult = (section === "overview" || (section === "operations" && selectedTab === "balances"))
    ? await supabase.rpc("admin_confirmer_balances", { p_date: selected }) : { data: [], error: null };
  if (ledgerResult.error && !["42883", "PGRST202"].includes(ledgerResult.error.code)) throw ledgerResult.error;
  const ledger = (ledgerResult.data ?? []) as { confirmer_id: string; balance_type_id: string; opening: string | null; received: string; allocated: string; available: string | null }[];
  const reconciliationResult = (section === "operations" && selectedTab === "balances")
    ? await supabase.rpc("reconciliation_confirmer_balances", { p_date: selected }) : { data: [], error: null };
  if (reconciliationResult.error && !["42883", "PGRST202"].includes(reconciliationResult.error.code)) throw reconciliationResult.error;
  const reconciliationLedger = (reconciliationResult.data ?? []) as typeof ledger;
  const getExclusionEvents = async () => {
    const data: { id: number; target_kind: string; target_id: string; excluded: boolean; reason: string; actor_id: string; created_at: string }[] = [];
    for (let start = 0; ; start += 500) {
      const page = await supabase.from("reconciliation_exclusion_events").select("id,target_kind,target_id,excluded,reason,actor_id,created_at").eq("company_id", actor.company_id).in("target_id", [...fundings, ...allocations].map((entry) => entry.id)).order("id", { ascending: false }).range(start, start + 499);
      if (page.error) return { data: [], error: page.error };
      data.push(...page.data);
      if (page.data.length < 500) return { data, error: null };
    }
  };
  const exclusionResult = section === "operations" && ["transfers", "cashier-transfers"].includes(selectedTab) && fundings.length + allocations.length > 0
    ? await getExclusionEvents() : { data: [], error: null };
  if (exclusionResult.error && !["42P01", "PGRST205"].includes(exclusionResult.error.code)) throw exclusionResult.error;
  const exclusionEvents = (exclusionResult.data ?? []) as { id: number; target_kind: string; target_id: string; excluded: boolean; reason: string; actor_id: string; created_at: string }[];
  const active = subscriptionActive(company);
  const activeTypes = types.filter((t) => t.active),
    confirmers = staff.filter((s) => s.role === "confirmer" && s.active),
    allCashiers = staff.filter((s) => s.role === "cashier"),
    cashiers = allCashiers.filter((s) => s.active),
    selectedCashier = allCashiers.find((s) => s.id === cashierId),
    filteredCashiers = allCashiers.filter((s) =>
      `${s.full_name} ${s.email}`
        .toLowerCase()
        .includes((search ?? "").trim().toLowerCase()),
    );
  const initialResult = section === "operations" && selectedTab === "balances" ? await supabase.from("confirmer_initial_balances_app").select("id,confirmer_id,balance_type_id,amount") : { data: [], error: null };
  if (initialResult.error) throw initialResult.error;
  const initialBalances = (initialResult.data ?? []) as { id: string; confirmer_id: string; balance_type_id: string; amount: string }[];
  const initialCorrectionsResult = initialBalances.length ? await supabase.from("confirmer_initial_corrections_app").select("id,initial_id,corrected_amount,reason,author_id,created_at").in("initial_id",initialBalances.map((item) => item.id)).order("created_at",{ascending:false}).order("id",{ascending:false}) : { data: [], error: null };
  if (initialCorrectionsResult.error) throw initialCorrectionsResult.error;
  const initialCorrections = (initialCorrectionsResult.data ?? []) as { id: string; initial_id: string; corrected_amount: string; reason: string; author_id: string; created_at: string }[];
  const dailyShiftsResult = section === "overview" || section === "cashiers" ? await supabase.from("device_shifts").select("id,cashier_id,period,status").eq("company_id",actor.company_id).eq("business_date",selected) : { data: [], error: null };
  if (dailyShiftsResult.error) throw dailyShiftsResult.error;
  const dailyShifts = (dailyShiftsResult.data ?? []) as { id: string; cashier_id: string; period: string; status: string }[];
  const shiftReportsResult = dailyShifts.length ? await supabase.from("device_shift_reports").select("shift_id").in("shift_id",dailyShifts.map((shift) => shift.id)) : { data: [], error: null };
  if (shiftReportsResult.error) throw shiftReportsResult.error;
  const shiftReportIds = new Set((shiftReportsResult.data ?? []).map((item) => item.shift_id));
  const hasReport = (cashier: string, period: string) => reports.some((report) => report.cashier_id === cashier && report.period === period) || dailyShifts.some((shift) => shift.cashier_id === cashier && shift.period === period && shiftReportIds.has(shift.id));
  const shiftLabel = (cashier: string, period: string) => {
    const matches = dailyShifts.filter((shift) => shift.cashier_id === cashier && shift.period === period);
    if (matches.length) return matches.map((shift) => ({ assigned: "Not started", open: "In progress", handover_review: "Opening review", closing_review: "Awaiting review", closed: "Reviewed" }[shift.status] ?? shift.status.replaceAll("_", " "))).join(", ");
    return reports.some((report) => report.cashier_id === cashier && report.period === period) ? "Legacy report submitted" : "No shift record";
  };
  const awaitingShiftReview = dailyShifts.filter((shift) => shift.status === "closing_review" || shift.status === "handover_review").length;
  const differences = acks.filter(
    (a) =>
      a.status === "difference" &&
      allocations.some((x) => x.id === a.allocation_id),
  );
  const problemResult = section === "overview" ? await supabase.rpc("open_transfer_problems") : { data: [], error: null };
  if (problemResult.error) throw problemResult.error;
  const openProblems = (problemResult.data ?? []) as { business_date: string }[];
  const pendingAcknowledgements = allocations.filter(
    (entry) => !acks.some((ack) => ack.allocation_id === entry.id) && transferState(adminTransferEvents.events, adminTransferEvents.reviews, "allocation", entry.id).status !== "Confirmed",
  ).length;
  const selectedAllocations = selectedCashier
    ? allocations.filter((entry) => entry.cashier_id === selectedCashier.id)
    : [];
  const selectedReports = selectedCashier
    ? reports.filter((report) => report.cashier_id === selectedCashier.id)
    : [];
  const transferHistoryItems: TransferHistoryItem[] = section === "operations" && ["transfers", "cashier-transfers"].includes(selectedTab)
    ? [...fundings.map((entry) => ({ entry, kind: "funding" as const })), ...allocations.map((entry) => ({ entry, kind: "allocation" as const }))]
      .filter(({ kind }) => transferMatchesDirection(kind, selectedDirection))
      .filter(({ entry, kind }) => [nameOf(staff, entry.created_by), nameOf(staff, kind === "funding" ? entry.confirmer_id : entry.cashier_id), typeOf(types, entry.balance_type_id), entry.reference].join(" ").toLowerCase().includes((search ?? "").trim().toLowerCase()))
      .sort((a, b) => b.entry.created_at.localeCompare(a.entry.created_at))
      .map(({ entry, kind }) => {
        const receipt = kind === "funding" ? ledgerReceipts.find((item) => item.funding_id === entry.id) : undefined;
        const acknowledgement = kind === "allocation" ? acks.find((item) => item.allocation_id === entry.id) : undefined;
        const sentAmount = latest(corrections, kind, entry.id)?.corrected_amount ?? entry.amount;
        const receivedAmount = receipt ? latest(corrections, "receipt", receipt.id)?.corrected_amount ?? receipt.amount : undefined;
        const response = transferState(adminTransferEvents.events, adminTransferEvents.reviews, kind, entry.id);
        const hadProblem = adminTransferEvents.events.some((event) => (kind === "funding" ? event.funding_id : event.allocation_id) === entry.id && event.status === "disputed");
        const status = kind === "funding" && receipt ? sameAmount(sentAmount, receivedAmount!) ? "Confirmed" : "Problem in previous record" : kind === "allocation" && acknowledgement ? acknowledgement.status === "difference" ? "Problem in previous record" : "Confirmed" : response.status === "Awaiting your confirmation" ? kind === "allocation" ? response.review ? staff.find((person) => person.id === response.review?.reviewed_by)?.role === "confirmer" ? "Resolved · Waiting for cashier confirmation" : "Reviewed · Waiting for cashier confirmation" : "Waiting for cashier confirmation" : "Awaiting receipt" : response.status === "Confirmed" && hadProblem ? "Confirmed after problem" : response.status;
        const from = nameOf(staff, entry.created_by);
        const to = nameOf(staff, kind === "funding" ? entry.confirmer_id : entry.cashier_id);
        const device = kind === "allocation" && entry.device_shift_id ? ledgerDevices.find((item) => item.id === ledgerShifts.find((shift) => shift.id === entry.device_shift_id)?.device_id)?.name ?? "Device" : undefined;
        const exclusionHistory = exclusionEvents.filter((event) => event.target_kind === kind && event.target_id === entry.id);
        const excluded = exclusionHistory[0]?.excluded ?? false;
        return {
          id: entry.id, kind, from, to, device,
          balance: typeOf(types, entry.balance_type_id), amount: money(sentAmount), reference: entry.reference,
          status: <><Badge tone={status.startsWith("Confirmed") ? "good" : status.includes("Problem") ? "warn" : "neutral"}>{status}</Badge>{excluded && <Badge tone="warn">Excluded from reconciliation</Badge>}</>,
          sentAt: displayTime(entry.sent_at ?? entry.created_at, company.timezone),
          timeIssue: transferTimeIssue(entry.sent_at, response.event?.status === "confirmed" ? response.event.created_at : null),
          details: <div className="transfer-history-events">
            <p className="tiny">Recorded by {from} on {displayTime(entry.created_at, company.timezone)} · Business date {displayDate(entry.business_date)}</p>
            {entry.notes && <div className="transfer-history-event"><strong>Transfer notes</strong><p>{entry.notes}</p></div>}
            <div className="transfer-history-event"><strong>Reconciliation: {exclusionResult.error ? "status unavailable" : excluded ? "excluded" : "included"}</strong><p>This changes reconciliation totals only. Operational balances and transfer history remain unchanged.</p>
              {exclusionHistory.map((event) => <p className="tiny" key={event.id}>{event.excluded ? "Excluded" : "Included again"} by {nameOf(staff, event.actor_id)} on {displayTime(event.created_at, company.timezone)}: {event.reason}</p>)}
              {exclusionResult.error ? <p className="form-warning">Apply the reconciliation exclusion migration to change this status.</p> : active && <details><summary>{excluded ? "Include in reconciliation again" : "Exclude from reconciliation"}</summary><ConfirmForm action={setReconciliationExclusion} message={excluded ? "Include this transfer in reconciliation again?" : "Exclude this transfer from reconciliation?"} className="stack"><input type="hidden" name="transfer_id" value={entry.id} /><input type="hidden" name="kind" value={kind} /><input type="hidden" name="excluded" value={String(!excluded)} /><input type="hidden" name="return_to" value={transferReturnTo} /><Field label="Reason" name="reason" required /><button className="btn secondary small">{excluded ? "Include transfer" : "Exclude transfer"}</button></ConfirmForm></details>}
            </div>
            {kind === "allocation" && !acknowledgement && !response.event && <div className="transfer-history-event"><strong>Waiting for cashier confirmation</strong><p>{to} has not responded to this transfer yet.</p></div>}
            {receipt && <p>Received {money(receivedAmount)} on {displayTime(receipt.created_at, company.timezone)}</p>}
            {acknowledgement && <div className="transfer-history-event"><strong>{acknowledgement.status === "difference" ? "Problem in previous record" : "Confirmed in previous record"}</strong><p>{to} · {displayTime(acknowledgement.created_at, company.timezone)}{acknowledgement.note && ` · ${acknowledgement.note}`}</p></div>}
            {corrections.filter((correction) => correction.target_id === entry.id || correction.target_id === receipt?.id).map((correction) => <div className="transfer-history-event" key={correction.id}><strong>Amount corrected</strong><p>{money(correction.original_amount)} to {money(correction.corrected_amount)} · {correction.reason}</p><small>{correction.author_name} · {displayTime(correction.created_at, company.timezone)}</small></div>)}
            {adminTransferEvents.events.filter((event) => (kind === "funding" ? event.funding_id : event.allocation_id) === entry.id).map((event) => { const review = adminTransferEvents.reviews.find((item) => item.response_id === event.id); return <div className="transfer-history-event" key={event.id}><strong>{event.status === "confirmed" ? "Confirmed" : "Problem reported"}</strong><p>{nameOf(staff, event.actor_id)} · {displayTime(event.created_at, company.timezone)}{event.reason && ` · ${event.reason}`}</p>{review && <p>{staff.find((person) => person.id === review.reviewed_by)?.role === "confirmer" ? "Resolved" : "Reviewed"} by {nameOf(staff, review.reviewed_by)}: {review.note} ({displayTime(review.created_at, company.timezone)})</p>}</div>; })}
            {response.event?.status === "disputed" && !response.review && <div className="transfer-history-action"><Correct kind={kind} entry={entry} corrections={corrections} timezone={company.timezone} enabled={active} returnTo={transferReturnTo} /><p className="tiny">Correct the amount first if needed, then request confirmation again.</p><form action={reviewTransferProblem} className="stack"><input type="hidden" name="response_id" value={response.event.id} /><input type="hidden" name="return_to" value={transferReturnTo} /><Field label="Review note" name="note" required /><button className="btn secondary small">Request confirmation again</button></form></div>}
          </div>,
        };
      })
    : [];
  const reconciliationCard = <Card title="Reconciliation balances" description={`Business date ${displayDate(selected)}. Transfers marked as excluded are omitted; corrections use their latest values.`}>
    {reconciliationResult.error ? <Empty text="Apply the reconciliation exclusion migration to see these totals." /> : reconciliationLedger.length ? types.map((type) => {
      const entries = reconciliationLedger.filter((entry) => entry.balance_type_id === type.id);
      return entries.length ? <section className="balance-ledger" key={type.id}><h3>{type.name}</h3><div className="tablewrap"><table className="table"><thead><tr><th>Confirmer</th><th>Opening</th><th>+ Received</th><th>- Allocated</th><th>= Reconciliation total</th></tr></thead><tbody>{entries.map((entry) => <tr key={entry.confirmer_id}><td>{nameOf(staff, entry.confirmer_id)}</td><td>{entry.opening === null ? "Initial balance needed" : money(entry.opening)}</td><td>{money(entry.received)}</td><td>{money(entry.allocated)}</td><td><strong>{entry.available === null ? "Unavailable" : money(entry.available)}</strong></td></tr>)}</tbody></table></div></section> : null;
    }) : <Empty text="No confirmer balances to show." />}
    <p className="tiny">These figures are for reconciliation and include pending allocations as reservations. They are not the operational amount available to send. Review exclusions in transfer history; raw CSV exports include all records.</p>
  </Card>;
  return (
    <div className="grid">
      {section === "overview" && (
        <>
          <Card title="Needs action" description={`Business date: ${displayDate(selected)} | ${company.timezone}`} action={<Link className="btn small" href={`/dashboard/operations?date=${selected}&tab=shifts`}>Review shifts <ArrowRight size={16} /></Link>}>
            <p>{awaitingShiftReview} shift{awaitingShiftReview === 1 ? "" : "s"} awaiting review | {pendingAcknowledgements} allocation{pendingAcknowledgements === 1 ? "" : "s"} awaiting confirmation | {openProblems.length} transfer problem{openProblems.length === 1 ? "" : "s"}</p>
            <form action="/dashboard" className="date-filter"><label htmlFor="overview-date">Business date</label><input id="overview-date" type="date" name="date" defaultValue={selected} /><button className="btn secondary small">View selected date</button></form><div className="inline"><Link href={`/dashboard/operations?date=${selected}&tab=send`}>Send to confirmer</Link><Link href={`/dashboard/operations?date=${selected}&tab=transfers`}>View transfers</Link></div>
          </Card>
          {openProblems.length > 0 && <div className="banner warn span12">A transfer problem needs review. <Link href={`/dashboard/operations?date=${openProblems[0].business_date}&tab=transfers`}>Review transfer</Link></div>}
          <section className="span12 stats-grid" aria-label="Daily summary">
            <div className="stat-card">
              <div className="stat-icon">
                <UsersRound size={23} />
              </div>
              <div>
                <span>Active cashiers</span>
                <strong>{cashiers.length}</strong>
                <small>{allCashiers.length} total on your team</small>
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-icon">
                <ClipboardCheck size={23} />
              </div>
              <div>
                <span>Device shift reports submitted</span>
                <strong>{shiftReportIds.size}</strong>
                <small>{displayDate(selected)}</small>
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-icon">
                <CircleAlert size={23} />
              </div>
              <div>
                <span>Needs attention</span>
                <strong>
                  {awaitingShiftReview +
                    pendingAcknowledgements +
                    differences.length}
                </strong>
                <small>Shift reviews and allocations</small>
              </div>
            </div>
          </section>
          <Card
            title="Review cashier records"
            description={`Reports and allocations for ${displayDate(selected)} in ${company.timezone}.`}
            action={
              <Link
                className="btn small"
                href={`/dashboard/cashiers?date=${selected}`}
              >
                View cashiers <ArrowRight size={16} />
              </Link>
            }
          >
            <p className="muted" style={{ margin: 0 }}>
              {awaitingShiftReview} shift{awaitingShiftReview === 1 ? "" : "s"} awaiting review{" "}
              and {differences.length + pendingAcknowledgements} allocation
              {differences.length + pendingAcknowledgements === 1
                ? ""
                : "s"}{" "}
              needing review.
            </p>
          </Card>
          <Card title="Available to send" description={`Operational balances at the end of ${displayDate(selected)}. Includes recorded test transfers and reserved allocations.`} action={<Link className="btn secondary small" href={`/dashboard/operations?date=${selected}&tab=balances`}>View balance calculations</Link>}>
            {ledgerResult.error ? <Empty text="The available balances are unavailable until the database update is installed." /> : ledger.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Confirmer</th><th>Balance type</th><th>Available to send</th></tr></thead><tbody>{ledger.map((entry) => <tr key={`${entry.confirmer_id}-${entry.balance_type_id}`}><td>{nameOf(staff, entry.confirmer_id)}</td><td>{typeOf(types, entry.balance_type_id)}</td><td><strong>{entry.available === null ? "Initial balance needed" : entry.available.startsWith("-") ? `-${money(entry.available.slice(1))}` : money(entry.available)}</strong></td></tr>)}</tbody></table></div> : <Empty text="No confirmer balances to show." />}
            <p className="tiny">Detailed calculations and test-entry exclusions are under Balances.</p>
          </Card>
        </>
      )}
      {section === "cashiers" && (
        <>
          <DashboardTabs label="Cashier record sections" active={selectedCashier ? selectedTab : "list"} items={[
            { key: "list", label: "Cashiers", href: `/dashboard/cashiers?date=${selected}` },
            ...(selectedCashier ? [
              { key: "reports", label: "Daily reports", href: `/dashboard/cashiers?date=${selected}&cashier=${selectedCashier.id}&tab=reports` },
              { key: "allocations", label: "Allocations", href: `/dashboard/cashiers?date=${selected}&cashier=${selectedCashier.id}&tab=allocations` },
            ] : []),
          ]} />
          {!selectedCashier && <Card
            title="Cashiers"
            description={`Select a cashier to view their records · ${company.timezone}`}
            className="span12"
            action={
              <form
                className="inline"
                action="/dashboard/cashiers"
              >
                <input type="hidden" name="q" value={search ?? ""} />
                <input
                  aria-label="Business date"
                  name="date"
                  type="date"
                  defaultValue={selected}
                />
                <button className="btn secondary small">View cashiers for date</button>
              </form>
            }
          >
            <div id="cashiers" className="section-anchor" />
            <div className="inline" style={{ marginBottom: 14 }}>
              <SubscriptionBadge company={company} />
              <span className="tiny">
                Subscription ends{" "}
                {company.subscription_ends_on
                  ? displayDate(company.subscription_ends_on)
                  : "not set"}
              </span>
            </div>
            {!active && (
              <div className="banner warn">
                New entries are paused. History and CSV exports remain
                available.
              </div>
            )}
            <form
              className="cashier-search"
              action="/dashboard/cashiers"
            >
              <input type="hidden" name="date" value={selected} />
              <Search size={18} aria-hidden="true" />
              <input
                name="q"
                type="search"
                aria-label="Search cashiers"
                placeholder="Search cashiers by name or email"
                defaultValue={search ?? ""}
              />
              <button className="btn secondary small">Search</button>
            </form>
            <div className="tablewrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Cashier</th>
                    <th>Status</th>
                    <th>Morning</th>
                    <th>Night</th>
                    <th>Allocations</th>
                    <th>Receipt status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCashiers.map((c) => {
                    const own = allocations.filter(
                      (a) => a.cashier_id === c.id,
                    );
                    return (
                      <tr key={c.id}>
                        <td>
                          <div className="person-cell">
                            <span className="avatar small-avatar">
                              {c.full_name.trim().charAt(0).toUpperCase()}
                            </span>
                            <span>
                              <strong>{c.full_name}</strong>
                              <small>{c.email}</small>
                            </span>
                          </div>
                        </td>
                        <td>
                          <Badge tone={c.active ? "good" : "neutral"}>
                            {c.active ? "Active" : "Inactive"}
                          </Badge>
                        </td>
                        {["morning", "night"].map((period) => <td key={period}><Badge tone={hasReport(c.id, period) ? "good" : "neutral"}>{shiftLabel(c.id, period)}</Badge></td>)}
                        <td>{own.length}</td>
                        <td>
                          {own.some((entry) => acks.some((ack) => ack.allocation_id === entry.id && ack.status === "difference") || transferState(adminTransferEvents.events,adminTransferEvents.reviews,"allocation",entry.id).status === "Problem reported") ? <Badge tone="bad">Problem</Badge> : own.some((entry) => !acks.some((ack) => ack.allocation_id === entry.id) && transferState(adminTransferEvents.events,adminTransferEvents.reviews,"allocation",entry.id).status !== "Confirmed") ? <Badge tone="warn">Awaiting</Badge> : <Badge>Clear</Badge>}
                        </td>
                        <td>
                          <Link
                            className="open-link"
                            href={`/dashboard/cashiers?date=${selected}&cashier=${encodeURIComponent(c.id)}`}
                          >
                            Open <ArrowRight size={16} />
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {filteredCashiers.length === 0 && (
              <Empty
                text={
                  allCashiers.length
                    ? "No cashiers match your search."
                    : "Invite a cashier to start daily reporting."
                }
              />
            )}
            <p className="tiny">
              {awaitingShiftReview} shift{awaitingShiftReview === 1 ? "" : "s"} awaiting review ·{" "}
              {differences.length} flagged allocation
              {differences.length === 1 ? "" : "s"}
            </p>
          </Card>}
          {cashierId && !selectedCashier && (
            <div className="span12">
              <Empty text="This cashier is unavailable in your company." />
            </div>
          )}
          {selectedCashier && (
            <section id="cashier-records" className="span12 cashier-detail">
              <div className="detail-heading">
                <div className="person-cell">
                  <span className="avatar">
                    {selectedCashier.full_name.trim().charAt(0).toUpperCase()}
                  </span>
                  <span>
                    <span className="eyebrow">
                      CASHIER RECORDS · {displayDate(selected)}
                    </span>
                    <h2>{selectedCashier.full_name}</h2>
                    <small>{selectedCashier.email}</small>
                  </span>
                </div>
                <Link
                  className="btn secondary small"
                  href={`/dashboard/cashiers?date=${selected}`}
                >
                  Back to cashiers
                </Link>
                <Link className="btn secondary small" href={`/dashboard/activity?cashier=${selectedCashier.id}`}>
                  View edit history
                </Link>
                <form className="date-filter" action="/dashboard/cashiers">
                  <input type="hidden" name="cashier" value={selectedCashier.id} />
                  <input type="hidden" name="tab" value={selectedTab} />
                  <input aria-label="Business date" name="date" type="date" defaultValue={selected} />
                  <button className="btn secondary small">View records for date</button>
                </form>
              </div>
              <div className="detail-metrics">
                {["morning", "night"].map((period) => <div key={period}><span>{period === "morning" ? "Morning" : "Night"} report</span><strong>{shiftLabel(selectedCashier.id, period)}</strong></div>)}
                <div>
                  <span>Allocations</span>
                  <strong>{selectedAllocations.length}</strong>
                </div>
              </div>
              <div className="grid">
                {selectedTab === "reports" && <Card
                  title="Daily reports"
                  description="Previous reports are shown here. Device shift reports are in Device shifts."
                  className="span12"
                >
                  {selectedReports.length ? (
                    <div className="report-grid">
                      {[...selectedReports]
                        .sort((a, b) => a.period.localeCompare(b.period))
                        .map((report) => (
                          <article key={report.id} className="report-card">
                            <div className="report-head">
                              <div>
                                <span className="eyebrow">
                                  {report.period === "daily" ? "DAILY" : report.period.toUpperCase()} REPORT
                                </span>
                                <h3>{displayDate(report.business_date)}</h3>
                              </div>
                              <Badge>Submitted</Badge>
                            </div>
                            <div className="report-lines">
                              {dayLines
                                .filter((line) => line.report_id === report.id)
                                .map((line) => (
                                  <div className="report-line" key={line.id}>
                                    <span>
                                      {typeOf(types, line.balance_type_id)}
                                    </span>
                                    <Correct
                                      kind="report_line"
                                      entry={line}
                                      corrections={corrections}
                                      timezone={company.timezone}
                                      enabled={active}
                                      returnTo={`/dashboard/cashiers?date=${selected}&cashier=${selectedCashier.id}&tab=reports`}
                                    />
                                  </div>
                                ))}
                            </div>
                            {report.notes && (
                              <p className="tiny">Note: {report.notes}</p>
                            )}
                            <small className="muted">
                              Submitted{" "}
                              {displayTime(
                                report.submitted_at,
                                company.timezone,
                              )}
                            </small>
                          </article>
                        ))}
                    </div>
                  ) : (
                    <Empty text="No reports from this cashier for the selected date." />
                  )}
                </Card>}
                {selectedTab === "allocations" && <Card
                  title="Allocations and acknowledgements"
                  description="Funds assigned to this cashier on the selected date."
                  className="span12"
                >
                  <EntryTable
                    entries={selectedAllocations}
                    kind="allocation"
                    types={types}
                    staff={staff}
                    corrections={corrections}
                    timezone={company.timezone}
                    enabled={active}
                    returnTo={`/dashboard/cashiers?date=${selected}&cashier=${selectedCashier.id}&tab=allocations`}
                    extra={(entry) => {
                      const response = transferState(adminTransferEvents.events, adminTransferEvents.reviews, "allocation", entry.id);
                      const ack = acks.find(
                        (item) => item.allocation_id === entry.id,
                      );
                      return ack ? (
                        <span>
                          <Badge
                            tone={ack.status === "difference" ? "bad" : "good"}
                          >
                            {ack.status}
                          </Badge>
                          {ack.note && <span className="tiny">{ack.note}</span>}
                        </span>
                      ) : (
                        <Badge tone={response.status === "Confirmed" ? "good" : response.status === "Problem reported" ? "bad" : "warn"}>{response.status === "Awaiting your confirmation" ? "Awaiting cashier confirmation" : response.status}</Badge>
                      );
                    }}
                  />
                </Card>}
              </div>
            </section>
          )}
        </>
      )}
      {section === "operations" && (
        <>
          <DashboardTabs label="Shifts and transfers sections" active={selectedTab} items={[
            { key: "shifts", label: "Device shifts", href: `/dashboard/operations?date=${selected}&tab=shifts` },
            { key: "send", label: "Send to confirmer", href: `/dashboard/operations?date=${selected}&tab=send` },
            { key: "transfers", label: "All transfers", href: `/dashboard/operations?date=${selected}&tab=transfers` },
            { key: "balances", label: "Balances", href: `/dashboard/operations?date=${selected}&tab=balances` },
          ]} />
          <div id="operations" className="span12 section-title section-title-row">
            <div>
              <h2>{displayDate(selected)}</h2>
            </div>
            {selectedTab !== "shifts" && <form
              className="date-filter"
              action="/dashboard/operations"
            >
              <label htmlFor="operations-date">View another date</label>
              <input type="hidden" name="tab" value={selectedTab} />
              {selectedTab === "transfers" && <><input type="hidden" name="direction" value={selectedDirection} />{search && <input type="hidden" name="q" value={search} />}</>}
              <input
                id="operations-date"
                name="date"
                type="date"
                defaultValue={selected}
              />
              <button className="btn secondary small">View selected date</button>
            </form>}
          </div>
          {selectedTab === "shifts" && <div className="span12"><ShiftsView supabase={supabase} actor={actor} company={company} date={selected} shift={shift} /></div>}
          {selectedTab === "send" && <section className="span12 mini-stats" aria-label="Money sent to confirmers summary">
            <div><span>Funds sent</span><strong>{fundings.length}</strong><small>Transfer records for this date</small></div>
            <div><span>Receipts recorded</span><strong>{fundings.filter((f) => ledgerReceipts.some((r) => r.funding_id === f.id) || transferState(adminTransferEvents.events,adminTransferEvents.reviews,"funding",f.id).status === "Confirmed").length}</strong><small>Confirmed by your team</small></div>
            <div><span>Awaiting receipt</span><strong>{fundings.filter((f) => !ledgerReceipts.some((r) => r.funding_id === f.id) && transferState(adminTransferEvents.events,adminTransferEvents.reviews,"funding",f.id).status !== "Confirmed").length}</strong><small>Follow up with confirmers</small></div>
          </section>}
          {selectedTab === "send" && adminTransferEvents.events.some((event) => event.status === "disputed" && !adminTransferEvents.reviews.some((review) => review.response_id === event.id)) && <div className="banner warn span12">A transfer problem needs review. <Link href={`/dashboard/operations?date=${selected}&tab=transfers`}>Open transfers</Link></div>}
          {selectedTab === "send" && <Card
            title="Send to confirmer"
            description="Create a transfer for one confirmer and one balance type."
            className="span12"
          >
            {active ? (
              <ConfirmForm action={recordFunding} message="Record these funds as sent?" className="guided-form">
                <input
                  type="hidden"
                  name="return_to"
                  value={`/dashboard/operations?date=${selected}&tab=send`}
                />
                <div className="operation-form-grid">
                  <Field
                    label="Business date"
                    name="business_date"
                    type="date"
                    required
                    defaultValue={selected}
                  />
                  <Field label={`Actual date and time sent (${company.timezone})`} name="sent_local" type="datetime-local" required />
                  <Select
                    label="Confirmer"
                    name="confirmer_id"
                    options={confirmers.map((s) => ({
                      value: s.id,
                      label: s.full_name,
                    }))}
                  />
                  <Select
                    label="Balance type"
                    name="balance_type_id"
                    options={activeTypes.map((t) => ({
                      value: t.id,
                      label: t.name,
                    }))}
                  />
                  <Field
                    label="Amount sent"
                    name="amount"
                    required
                    placeholder="0.00"
                  />
                </div>
                <details><summary>Optional details</summary>
                <div className="operation-form-grid operation-form-grid-extra">
                  <Field label="Reference" name="reference" placeholder="Transfer or transaction reference" />
                  <div className="field">
                  <label htmlFor="funding_notes">Notes</label>
                  <textarea id="funding_notes" name="notes" placeholder="Anything the confirmer should know" />
                  </div>
                </div>
                </details>
                {(!confirmers.length || !activeTypes.length) && <p className="form-warning">Invite an active confirmer and add a balance type before sending funds.</p>}
                <div className="form-footer"><SubmitButton pendingLabel="Recording transfer…" disabled={!confirmers.length || !activeTypes.length}>Record money sent</SubmitButton></div>
              </ConfirmForm>
            ) : (
              <Empty text="Entries resume when the subscription is active." />
            )}
          </Card>}
        </>
      )}
      {section === "team" && (
        <>
          <DashboardTabs label="Team sections" active={selectedTab} items={[
            { key: "members", label: "Members", href: "/dashboard/team?tab=members" },
            { key: "invite", label: "Invite staff", href: "/dashboard/team?tab=invite" },
          ]} />
          {selectedTab === "members" && <section className="span12 mini-stats" aria-label="Team summary">
            <div><span>Team members</span><strong>{staff.length}</strong><small>{staff.filter((s) => s.active).length} active</small></div>
            <div><span>Cashiers</span><strong>{staff.filter((s) => s.role === "cashier").length}</strong><small>Submit daily records</small></div>
            <div><span>Confirmers</span><strong>{staff.filter((s) => s.role === "confirmer").length}</strong><small>Receive and allocate funds</small></div>
          </section>}
          {selectedTab === "members" && <Card
            title="Team members"
            description="Manage access for each person in your company."
            className="span12 team-card"
          >
            {staff.length ? (
              <div className="tablewrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Role</th>
                      <th>Status</th>
                      <th>Activity</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {staff.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <div className="person-cell"><span className="avatar small-avatar">{s.full_name.trim().charAt(0).toUpperCase()}</span><span><strong>{s.full_name}{s.id === actor.id ? " (you)" : ""}</strong><small>{s.email}</small></span></div>
                        </td>
                        <td>{s.role.replaceAll("_", " ")}</td>
                        <td>
                          <Badge tone={s.active ? "good" : "neutral"}>
                            {s.active ? "Active" : "Inactive"}
                          </Badge>
                        </td>
                        <td className="tiny">
                          {s.last_seen_at
                            ? displayTime(s.last_seen_at, company.timezone)
                            : "No activity yet"}
                        </td>
                        <td>
                          {s.id !== actor.id && (
                            <form action={toggleStaff}>
                              <input
                                type="hidden"
                                name="staff_id"
                                value={s.id}
                              />
                              <input
                                type="hidden"
                                name="active"
                                value={String(!s.active)}
                              />
                              <button className="textbtn">
                                {s.active ? "Deactivate" : "Reactivate"}
                              </button>
                            </form>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty text="No staff yet." />
            )}
          </Card>}
          {selectedTab === "invite" && <div id="invite-staff" className="span12 invite-anchor">
          <Card title="Invite a team member" description={process.env.NODE_ENV === "development" ? "Send an email invitation, or create a link for local testing." : "They will receive an email link to set their password."} className="span12 invite-card">
            <InviteStaffForm testLinksEnabled={process.env.NODE_ENV === "development"} />
          </Card>
          </div>}
        </>
      )}
      {section === "operations" && (
        <>
          {selectedTab === "balances" && <Card title="Operational confirmer balances" description={`Business date ${displayDate(selected)}. Opening carries forward earlier business dates; available is at the end of the selected date. Corrections use their latest values.`}>
            {ledgerResult.error ? <Empty text="Apply the latest database migration to see the balance calculation." /> : ledger.length ? types.map((type) => {
              const entries = ledger.filter((entry) => entry.balance_type_id === type.id);
              return entries.length ? <section className="balance-ledger" key={type.id}><h3>{type.name}</h3><div className="tablewrap"><table className="table"><thead><tr><th>Confirmer</th><th>Opening</th><th>+ Received</th><th>- Allocated</th><th>= Available</th></tr></thead><tbody>{entries.map((entry) => <tr key={entry.confirmer_id}><td>{nameOf(staff, entry.confirmer_id)}</td><td>{entry.opening === null ? "Initial balance needed" : entry.opening.startsWith("-") ? `-${money(entry.opening.slice(1))}` : money(entry.opening)}</td><td>{money(entry.received)}</td><td>{money(entry.allocated)}</td><td><strong>{entry.available === null ? "Unavailable" : entry.available.startsWith("-") ? `-${money(entry.available.slice(1))}` : money(entry.available)}</strong></td></tr>)}</tbody></table></div></section> : null;
            }) : <Empty text="No confirmer balances to show." />}
            <p className="tiny">Allocated includes pending and disputed transfers. A business date groups work; sent and confirmation times record when events occurred.</p>
          </Card>}
          {selectedTab === "balances" && reconciliationCard}
          {selectedTab === "balances" && <Card title="Confirmer starting and closing balances" description={`Balances entered for ${displayDate(selected)}.`} className="span12">
            {snapshots === null ? <Empty text="Confirmer balances are not ready yet. Ask the project owner to apply the database update." /> : snapshots.length ? (
              <div className="tablewrap"><table className="table"><thead><tr><th>Confirmer</th><th>Balance type</th><th>Stage</th><th>Amount</th><th>Recorded</th></tr></thead><tbody>
                {snapshots.map((snapshot) => <tr key={snapshot.id}>
                  <td>{nameOf(staff, snapshot.confirmer_id)}</td><td>{typeOf(types, snapshot.balance_type_id)}</td><td>{snapshot.kind === "opening" ? "Starting balance" : "Closing balance"}{snapshot.period !== "daily" && <small> ({snapshot.period})</small>}</td>
                  <td><Correct kind="balance_snapshot" entry={snapshot} corrections={corrections} timezone={company.timezone} enabled={active} returnTo={`/dashboard/operations?date=${selected}&tab=balances`} /></td>
                  <td>{displayTime(snapshot.created_at, company.timezone)}{snapshot.notes && <div className="tiny">{snapshot.notes}</div>}</td>
                </tr>)}
              </tbody></table></div>
            ) : <Empty text="No confirmer balances recorded for this date." />}
          </Card>}
          {selectedTab === "balances" && <Card title="Initial confirmer balances" className="span12">{initialBalances.length ? initialBalances.map((item) => <div key={item.id} className="allocation-card"><strong>{nameOf(staff,item.confirmer_id)} - {typeOf(types,item.balance_type_id)}: {money(initialCorrections.find((correction) => correction.initial_id === item.id)?.corrected_amount ?? item.amount)}</strong><details><summary>Correction and history</summary>{initialCorrections.filter((correction) => correction.initial_id === item.id).map((correction) => <p className="tiny" key={correction.id}>{money(correction.corrected_amount)} - {correction.reason} - {nameOf(staff,correction.author_id)} - {displayTime(correction.created_at,company.timezone)}</p>)}<ConfirmForm action={correctInitialBalance} message="Record this initial balance correction?" className="inline"><input type="hidden" name="return_to" value={`/dashboard/operations?date=${selected}&tab=balances`} /><input type="hidden" name="initial_id" value={item.id} /><Field label="Correct amount" name="amount" required /><Field label="Reason" name="reason" required /><button className="btn secondary small">Save correction</button></ConfirmForm></details></div>) : <Empty text="No initial balances set." />}</Card>}
          {selectedTab === "balances" && <Card title="Operational transfers by balance type" description="All amounts recorded for this date, including excluded transfers." className="span12">
            <div className="tablewrap"><table className="table"><thead><tr><th>Balance type</th><th>Boss sent</th><th>Confirmed received</th><th>Pending or disputed</th><th>Allocated to cashiers</th></tr></thead><tbody>{types.map((type) => {
              const sent = fundings.filter((entry) => entry.balance_type_id === type.id);
              const confirmed = sent.filter((entry) => ledgerReceipts.some((receipt) => receipt.funding_id === entry.id) || transferState(adminTransferEvents.events,adminTransferEvents.reviews,"funding",entry.id).status === "Confirmed");
              const waiting = sent.filter((entry) => !confirmed.some((item) => item.id === entry.id));
              const value = (entry: Entry, kind: string) => latest(corrections,kind,entry.id)?.corrected_amount ?? entry.amount;
              return <tr key={type.id}><td>{type.name}</td><td>{sumAmounts(sent.map((entry) => value(entry,"funding")))}</td><td>{sumAmounts(confirmed.map((entry) => { const receipt=ledgerReceipts.find((item) => item.funding_id === entry.id); return receipt ? value(receipt,"receipt") : value(entry,"funding"); }))}</td><td>{sumAmounts(waiting.map((entry) => value(entry,"funding")))}</td><td>{sumAmounts(allocations.filter((entry) => entry.balance_type_id === type.id).map((entry) => value(entry,"allocation")))}</td></tr>;
            })}</tbody></table></div>
          </Card>}
          {selectedTab === "transfers" && <Card title="All transfers" description="Boss to confirmer and confirmer to cashier transfers, with confirmation and history." className="span12">
            <form action="/dashboard/operations" className="inline"><input type="hidden" name="tab" value="transfers" /><input type="hidden" name="date" value={selected} /><label htmlFor="transfer-direction">Direction</label><select id="transfer-direction" name="direction" defaultValue={selectedDirection}><option value="all">All directions</option><option value="funding">Boss → confirmer</option><option value="allocation">Confirmer → cashier</option></select><input type="search" name="q" aria-label="Search transfers" placeholder="Search name, type or reference" defaultValue={search ?? ""} maxLength={100} /><button className="btn secondary small">Show transfers</button></form>
            {transferHistoryItems.length ? <TransferHistoryList items={transferHistoryItems} /> : <Empty text={fundings.length === 0 && allocations.length === 0 ? "No transfers recorded for this date." : "No transfers match these filters."} />}
          </Card>}
          {selectedTab === "transfers" && (fundings.length > 0 || allocations.length > 0 || receipts.length > 0) && <details className="card span12">
            <summary>Corrections and older receipts</summary>
            {fundings.length > 0 && <details><summary>Funds sent to confirmers</summary><EntryTable entries={fundings} kind="funding" types={types} staff={staff} corrections={corrections} timezone={company.timezone} enabled={active} returnTo={`/dashboard/operations?date=${selected}&tab=transfers`} extra={(entry) => <span>To {nameOf(staff, entry.confirmer_id)}</span>} /></details>}
            {allocations.length > 0 && <details><summary>Allocations to cashiers</summary><EntryTable entries={allocations} kind="allocation" types={types} staff={staff} corrections={corrections} timezone={company.timezone} enabled={active} returnTo={`/dashboard/operations?date=${selected}&tab=transfers`} extra={(entry) => <span>To {nameOf(staff, entry.cashier_id)} / From {nameOf(staff, entry.created_by)}</span>} /></details>}
            {receipts.length > 0 && <details><summary>Previous receipt records</summary><EntryTable entries={receipts} kind="receipt" types={types} staff={staff} corrections={corrections} timezone={company.timezone} enabled={active} returnTo={`/dashboard/operations?date=${selected}&tab=transfers`} extra={(entry) => { const funding = fundings.find((item) => item.id === entry.funding_id); if (!funding) return <span>Linked funding</span>; const sent = latest(corrections, "funding", funding.id)?.corrected_amount ?? funding.amount; const received = latest(corrections, "receipt", entry.id)?.corrected_amount ?? entry.amount; return <Badge tone={sameAmount(sent, received) ? "good" : "bad"}>{sameAmount(sent, received) ? "Matches funding" : "Difference to review"}</Badge>; }} /></details>}
          </details>}
        </>
      )}
      {section === "settings" && (
        <>
          <DashboardTabs label="Settings sections" active={selectedTab} items={[
            { key: "image", label: "Company image", href: "/dashboard/settings?tab=image" },
            { key: "types", label: "Balance types", href: "/dashboard/settings?tab=types" },
            { key: "timezone", label: "Timezone", href: "/dashboard/settings?tab=timezone" },
            { key: "exports", label: "Exports", href: "/dashboard/settings?tab=exports" },
          ]} />
          {selectedTab === "image" && <Card title="Company image" className="span12">
            {logoReady ? <form action={uploadCompanyLogo} className="inline">
              <input type="file" name="logo" accept="image/png,image/jpeg,image/webp" aria-label="Company image" required style={{ maxWidth: 360 }} />
              <SubmitButton pendingLabel="Uploading…">Upload image</SubmitButton>
              <span className="tiny">PNG, JPEG, or WebP · under 900 KB</span>
            </form> : <p className="tiny">Company image upload will be available after the logo migration is applied.</p>}
          </Card>}
          {selectedTab === "types" && <Card title="Balance types" className="span12">
            <div className="stack">
              {types.map((t) => (
                <div
                  key={t.id}
                  className="inline"
                  style={{ justifyContent: "space-between" }}
                >
                  <span>
                    {t.name}{" "}
                    <Badge tone={t.active ? "good" : "neutral"}>
                      {t.active ? "Active" : "Inactive"}
                    </Badge>
                  </span>
                  <form action={toggleBalanceType}>
                    <input type="hidden" name="type_id" value={t.id} />
                    <input
                      type="hidden"
                      name="active"
                      value={String(!t.active)}
                    />
                    <button className="textbtn">
                      {t.active ? "Disable" : "Enable"}
                    </button>
                  </form>
                </div>
              ))}
              <form action={addBalanceType} className="inline">
                <input
                  name="name"
                  aria-label="New balance type"
                  placeholder="New balance type"
                  required
                  style={{ maxWidth: 220 }}
                />
                <button className="btn secondary">Add type</button>
              </form>
            </div>
          </Card>}
          {selectedTab === "timezone" && <Card title="Timezone" className="span12">
            <p className="tiny">Current timezone: {company.timezone}</p>
            <form action={setTimezone} className="inline">
                <input
                  name="timezone"
                  aria-label="IANA timezone"
                  defaultValue={company.timezone}
                  placeholder="Africa/Lagos"
                  style={{ maxWidth: 220 }}
                  required
                />
                <button className="btn secondary">Save timezone</button>
            </form>
          </Card>}
          {selectedTab === "exports" && <Card
            title="Export records"
            description="CSV files contain this company’s records only."
            className="span12"
          >
            <ExportLinks />
            <p className="tiny">
              Keep exported files secure. Database backups require a separate
              production plan.
            </p>
          </Card>}
        </>
      )}
    </div>
  );
}

function EntryTable({
  entries,
  kind,
  types,
  staff,
  corrections,
  timezone,
  enabled,
  returnTo,
  availableBalances,
  extra,
}: {
  entries: Entry[];
  kind: string;
  types: BalanceType[];
  staff: Staff[];
  corrections: Correction[];
  timezone: string;
  enabled: boolean;
  returnTo?: string;
  availableBalances?: { balance_type_id: string; available: string | null }[];
  extra?: (entry: Entry) => React.ReactNode;
}) {
  return entries.length ? (
    <div className="tablewrap">
      <table className="table">
        <thead>
          <tr>
            <th>Business date</th>
            <th>Type</th>
            <th>Amount</th>
            <th>Reference / notes</th>
            <th>By / status</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id}>
              <td>{displayDate(e.business_date)}</td>
              <td>{typeOf(types, e.balance_type_id)}</td>
              <td>
                <Correct
                  kind={kind}
                  entry={e}
                  corrections={corrections}
                  timezone={timezone}
                  enabled={enabled}
                  returnTo={returnTo}
                  availableAmount={availableBalances?.find((balance) => balance.balance_type_id === e.balance_type_id)?.available}
                />
              </td>
              <td>
                {e.reference || "—"}
                <div className="tiny">{e.notes}</div>
              </td>
              <td>
                {extra?.(e) ?? nameOf(staff, e.created_by)}
                <div className="tiny">
                  Recorded {displayTime(e.created_at, timezone)}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <Empty text={`No ${kind} entries for this date.`} />
  );
}

export async function ConfirmerView({
  supabase,
  actor,
  date,
  tab,
  testDate,
  testShift,
}: {
  supabase: Client;
  actor: Actor;
  date?: string;
  tab?: string;
  testDate?: string;
  testShift?: "morning" | "night";
}) {
  const results = await Promise.all([
    supabase.from("companies").select("*").eq("id", actor.company_id).single(),
    supabase
      .from("balance_types")
      .select("id,name,active")
      .eq("company_id", actor.company_id),
    supabase
      .from("profiles")
      .select("id,company_id,full_name,email,role,active,last_seen_at")
      .eq("company_id", actor.company_id),
    supabase
      .from("fundings_app")
      .select("*")
      .eq("company_id", actor.company_id)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("receipts_app")
      .select("*")
      .eq("company_id", actor.company_id)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("allocations_app")
      .select("*")
      .eq("company_id", actor.company_id)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("acknowledgements")
      .select("*")
      .eq("company_id", actor.company_id),
  ]);
  results.forEach((result) => {
    if (result.error) throw result.error;
  });
  const [
    { data: companyData },
    { data: typeData },
    { data: staffData },
    { data: fundingData },
    { data: receiptData },
    { data: allocationData },
    { data: ackData },
  ] = results;
  if (!companyData) return <Empty text="Company is unavailable." />;
  const company = companyData as Company,
    types = rows(typeData) as BalanceType[],
    staff = rows(staffData) as Staff[],
    fundings = rows(fundingData) as Entry[],
    receipts = rows(receiptData) as Entry[],
    allocations = rows(allocationData) as Entry[],
    acks = rows(ackData) as Ack[];
  const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ? date : undefined;
  const day = selectedDate ?? testDate ?? businessToday(company.timezone);
  const snapshots = await getBalanceSnapshots(supabase, actor.company_id!, selectedDate ?? testDate ?? businessToday(company.timezone));
  const corrections = await getCorrections(
    supabase,
    [...fundings, ...receipts, ...allocations, ...(snapshots ?? [])].map((x) => x.id),
  );
  const active = subscriptionActive(company),
    activeTypes = types.filter((t) => t.active);
  const [shiftResult, deviceResult, availableResult] = await Promise.all([
    supabase.from("device_shift_assignments").select("id,device_id,cashier_id,period"),
    supabase.from("devices").select("id,name"),
    supabase.rpc("confirmer_available"),
  ]);
  if (shiftResult.error) throw shiftResult.error;
  if (deviceResult.error) throw deviceResult.error;
  if (availableResult.error) throw availableResult.error;
  const shiftOptions = ((shiftResult.data ?? []) as { id: string; device_id: string; cashier_id: string; period: string }[])
    .sort((a, b) => Number(b.period === testShift) - Number(a.period === testShift));
  const devices = (deviceResult.data ?? []) as { id: string; name: string }[];
  const availableBalances = (availableResult.data ?? []) as { balance_type_id: string; initial: string | null; received: string; allocated: string; available: string | null }[];
  const incomingTransferEvents = await transferEvents(supabase, fundings.map((item) => item.id), allocations.map((item) => item.id));
  const qaResult = await supabase.from("allocations_app").select("id").eq("created_by", actor.id).eq("reference", "QA-TEST-20261218-01-A").limit(1);
  if (qaResult.error) throw qaResult.error;
  const hasQaRecords = (qaResult.data ?? []).length > 0;
  const selectedTab = (["balances", "funding", "allocate", "history"].includes(tab ?? "") ? tab! : "funding");
  const balanceUrl = selectedDate ? `/dashboard?tab=balances&date=${selectedDate}` : "/dashboard?tab=balances";
  const allocationHistoryItems: AllocationHistoryItem[] = selectedTab === "history" ? allocations.map((entry) => {
    const legacy = acks.find((item) => item.allocation_id === entry.id);
    const response = transferState(incomingTransferEvents.events, incomingTransferEvents.reviews, "allocation", entry.id);
    const status = legacy ? (legacy.status === "difference" ? "Problem in previous record" : "Confirmed in previous record") : response.status === "Awaiting your confirmation" ? "Awaiting cashier confirmation" : response.status;
    const cashier = nameOf(staff, entry.cashier_id);
    const entryCorrections = corrections.filter((item) => item.target_kind === "allocation" && item.target_id === entry.id);
    const events = incomingTransferEvents.events.filter((item) => item.allocation_id === entry.id);
    return {
      id: entry.id,
      date: displayDate(entry.business_date),
      type: typeOf(types, entry.balance_type_id),
      amount: money(entryCorrections[0]?.corrected_amount ?? entry.amount),
      reference: entry.reference,
      notes: entry.notes,
      cashier,
      recordedAt: displayTime(entry.created_at, company.timezone),
      sentAt: displayTime(entry.sent_at ?? entry.created_at, company.timezone),
      status: <Badge tone={status.includes("Problem") ? "bad" : status.startsWith("Confirmed") ? "good" : "warn"}>{status}</Badge>,
      details: <>
        <h3>Amount and corrections</h3>
        <Correct kind="allocation" entry={entry} corrections={corrections} timezone={company.timezone} enabled={active && !legacy && response.event?.status !== "confirmed" && !response.review} returnTo="/dashboard?tab=history" availableAmount={availableBalances.find((balance) => balance.balance_type_id === entry.balance_type_id)?.available} responseId={response.event?.status === "disputed" && !response.review ? response.event.id : undefined} />
        <h3 style={{ marginTop: 28 }}>Record history</h3>
        <div className="transfer-history-events">
          <div className="transfer-history-event"><strong>Money sent recorded</strong><p>Sent by {nameOf(staff, entry.created_by)} to {cashier}</p><small>{displayTime(entry.sent_at ?? entry.created_at, company.timezone)}</small></div>
          {entryCorrections.map((correction) => <div className="transfer-history-event" key={correction.id}><strong>Amount corrected</strong><p>{money(correction.original_amount)} to {money(correction.corrected_amount)} · {correction.reason}</p><small>{correction.author_name || "A team member"} · {displayTime(correction.created_at, company.timezone)}</small></div>)}
          {legacy && <div className="transfer-history-event"><strong>{legacy.status === "difference" ? "Problem in previous record" : "Confirmed in previous record"}</strong>{legacy.note && <p>{legacy.note}</p>}<small>{displayTime(legacy.created_at, company.timezone)}</small></div>}
          {events.map((event) => { const review = incomingTransferEvents.reviews.find((item) => item.response_id === event.id); return <div className="transfer-history-event" key={event.id}><strong>{event.status === "confirmed" ? "Confirmed" : "Problem reported"}</strong><p>{nameOf(staff, event.actor_id)}{event.reason && ` · ${event.reason}`}</p><small>{displayTime(event.created_at, company.timezone)}</small>{review && <p>{staff.find((person) => person.id === review.reviewed_by)?.role === "confirmer" ? "Resolved" : "Reviewed"} by {nameOf(staff, review.reviewed_by)}: {review.note} ({displayTime(review.created_at, company.timezone)})</p>}</div>; })}
          {!legacy && events.length === 0 && <div className="transfer-history-event"><strong>Awaiting confirmation</strong><p>{cashier} has not responded yet.</p></div>}
        </div>
      </>,
    };
  }) : [];
  let dailyReceived = new Map<string, string>();
  let dailyAllocated = new Map<string, string>();
  if (selectedTab === "allocate") {
    const [dayFundingResult, dayReceiptResult, dayAllocationResult] = await Promise.all([
      supabase.from("fundings_app").select("id,balance_type_id,amount").eq("company_id", actor.company_id).eq("confirmer_id", actor.id).eq("business_date", day),
      supabase.from("receipts_app").select("id,funding_id,balance_type_id,amount").eq("company_id", actor.company_id).eq("created_by", actor.id).eq("business_date", day),
      supabase.from("allocations_app").select("id,balance_type_id,amount").eq("company_id", actor.company_id).eq("created_by", actor.id).eq("business_date", day),
    ]);
    for (const result of [dayFundingResult, dayReceiptResult, dayAllocationResult]) if (result.error) throw result.error;
    const dayFundings = dayFundingResult.data ?? [];
    const dayReceipts = dayReceiptResult.data ?? [];
    const dayAllocations = dayAllocationResult.data ?? [];
    const [dayEvents, dayCorrections, linkedReceiptsResult] = await Promise.all([
      transferEvents(supabase, dayFundings.map((entry) => entry.id), []),
      getCorrections(supabase, [...dayFundings, ...dayReceipts, ...dayAllocations].map((entry) => entry.id)),
      dayFundings.length ? supabase.from("receipts_app").select("funding_id").in("funding_id", dayFundings.map((entry) => entry.id)) : Promise.resolve({ data: [], error: null }),
    ]);
    if (linkedReceiptsResult.error) throw linkedReceiptsResult.error;
    const legacyFundingIds = new Set((linkedReceiptsResult.data ?? []).map((entry) => entry.funding_id));
    const confirmedDayFundings = dayFundings.filter((entry) => !legacyFundingIds.has(entry.id) && transferState(dayEvents.events, dayEvents.reviews, "funding", entry.id).status === "Confirmed");
    const effective = (entry: { id: string; amount: string }, kind: string) => latest(dayCorrections, kind, entry.id)?.corrected_amount ?? entry.amount;
    dailyReceived = new Map(types.map((type) => [type.id, sumAmounts([
      ...dayReceipts.filter((entry) => entry.balance_type_id === type.id).map((entry) => effective(entry, "receipt")),
      ...confirmedDayFundings.filter((entry) => entry.balance_type_id === type.id).map((entry) => effective(entry, "funding")),
    ])]));
    dailyAllocated = new Map(types.map((type) => [type.id, sumAmounts(dayAllocations.filter((entry) => entry.balance_type_id === type.id).map((entry) => effective(entry, "allocation")))]));
  }
  const incomingComplete = (entry: Entry) => receipts.some((receipt) => receipt.funding_id === entry.id) || transferState(incomingTransferEvents.events, incomingTransferEvents.reviews, "funding", entry.id).status === "Confirmed";
  const pendingFunding = fundings.filter((entry) => !incomingComplete(entry));
  const completedFunding = fundings.filter(incomingComplete);
  const fundingCard = (f: Entry) => {
              const received = receipts.find((r) => r.funding_id === f.id);
              const sent =
                latest(corrections, "funding", f.id)?.corrected_amount ??
                f.amount;
              const got = received && (latest(corrections, "receipt", received.id)?.corrected_amount ?? received.amount);
              const response = transferState(incomingTransferEvents.events, incomingTransferEvents.reviews, "funding", f.id);
              const status = received ? (sameAmount(sent, got!) ? "Confirmed (previous record)" : "Problem in previous record") : response.status;
              const timeIssue = transferTimeIssue(f.sent_at, response.event?.status === "confirmed" ? response.event.created_at : null);
              return (
                <div className="card" style={{ boxShadow: "none" }} key={f.id}>
                  <div className="inline">
                    <strong>
                      {typeOf(types, f.balance_type_id)} {money(sent)}
                    </strong>
                    <span className="tiny">Business date {displayDate(f.business_date)} · Sent {displayTime(f.sent_at ?? f.created_at, company.timezone)}</span>
                    <Badge tone={status.startsWith("Confirmed") ? "good" : status.includes("Problem") ? "bad" : "warn"}>{status}</Badge>
                  </div>
                  {timeIssue && <p className="form-warning">{timeIssue}</p>}
                  {f.reference && <p className="tiny">Ref: {f.reference}</p>}
                  {f.notes && <p className="tiny">{f.notes}</p>}
                  <p className="tiny">From {nameOf(staff, f.created_by)}</p>
                  {response.event?.status === "disputed" && !response.review && <p className="form-warning">Problem reported: {response.event.reason}</p>}
                  {response.review && <p className="tiny">Problem update: {response.review.note}</p>}
                  {!received && response.status === "Awaiting your confirmation" && active && <TransferResponse id={f.id} kind="funding" amount={sent} typeName={typeOf(types,f.balance_type_id)} sender={nameOf(staff,f.created_by)} returnTo="/dashboard?tab=funding" />}
                  {response.event?.status === "confirmed" && <p className="tiny">Confirmed {displayTime(response.event.created_at,company.timezone)}</p>}
                </div>
              );
  };
  return (
    <div className="grid">
      <DashboardTabs label="Confirmer sections" active={selectedTab} items={[
        { key: "funding", label: "1. Confirm receipt from boss", href: "/dashboard?tab=funding" },
        { key: "allocate", label: "2. Send to cashier", href: "/dashboard?tab=allocate" },
        { key: "history", label: "3. View history", href: "/dashboard?tab=history" },
        { key: "balances", label: "One-time setup: initial balances", href: balanceUrl, separate: true },
      ]} />
      {selectedTab === "balances" && <Card title="One-time setup: initial balances" description="Set these once, separately from daily transfers. Enter the balance from before all transfers already recorded in this app. Existing transfers are included in your available balance." className="span12">
        {availableBalances.map((entry) => <div key={entry.balance_type_id} className="inline"><strong>{typeOf(types, entry.balance_type_id)}</strong>{entry.initial === null ? <ConfirmForm action={setInitialBalance} message="Set this initial balance?" className="inline"><input type="hidden" name="balance_type_id" value={entry.balance_type_id} /><Field label="Initial balance" name="amount" required placeholder="0.00" /><button className="btn small">Save initial balance</button></ConfirmForm> : <span>{money(entry.initial)}</span>}</div>)}
        <details><summary>Previous balance history</summary>{snapshots?.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Date</th><th>Type</th><th>Stage</th><th>Amount</th></tr></thead><tbody>{snapshots.map((item) => <tr key={item.id}><td>{displayDate(item.business_date)}</td><td>{typeOf(types,item.balance_type_id)}</td><td>{item.kind}</td><td>{money(latest(corrections,"balance_snapshot",item.id)?.corrected_amount ?? item.amount)}</td></tr>)}</tbody></table></div> : <Empty text="No previous balances." />}</details>
      </Card>}
      {selectedTab === "funding" && <Card
        title="Confirm receipt from boss"
        description="Pending transfers and reported problems appear here. Check the details before confirming."
        className="span12"
      >
        {pendingFunding.length ? (
          <div className="stack">
            {pendingFunding.map(fundingCard)}
          </div>
        ) : (
          <Empty text="No incoming transfers need your response." />
        )}
      </Card>}
      {selectedTab === "allocate" && <Card
        title="Send to cashier"
        description={`Daily activity for ${displayDate(day)}, with money sent across all dates. Cashiers confirm receipt themselves.`}
        className="span12"
      >
        {availableBalances.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Balance type</th><th>Initial balance</th><th>+ Confirmed received</th><th>- Sent to cashiers</th><th>= Available now</th></tr></thead><tbody>{availableBalances.map((entry) => <tr key={entry.balance_type_id}><td><strong>{typeOf(types, entry.balance_type_id)}</strong></td><td>{entry.initial === null ? "Not set" : money(entry.initial)}</td><td>{money(entry.received)}</td><td>{money(entry.allocated)}</td><td><strong>{entry.available === null ? "Set initial balance" : money(entry.available)}</strong></td></tr>)}</tbody></table></div> : <Empty text="No balance types available." />}
        <p className="tiny">This calculation covers all business dates, from the initial balance through now. Activity on {displayDate(day)} is shown separately below.</p>
        <div className="tablewrap"><table className="table"><thead><tr><th>Balance type</th><th>Confirmed received on {displayDate(day)}</th><th>Sent to cashiers on {displayDate(day)}</th></tr></thead><tbody>{availableBalances.map((entry) => <tr key={entry.balance_type_id}><td>{typeOf(types, entry.balance_type_id)}</td><td>{dailyReceived.get(entry.balance_type_id) ?? "0.00"}</td><td>{dailyAllocated.get(entry.balance_type_id) ?? "0.00"}</td></tr>)}</tbody></table></div>
        <p className="tiny">The available balance carries forward between days. Money sent to cashiers is deducted immediately, including transfers awaiting confirmation or under dispute. Business date groups the work; the actual sent time is recorded separately.</p>{hasQaRecords && <p className="form-warning">The QA test transfer remains in this operational balance even if an admin excludes it from reconciliation.</p>}
        {active ? (
        <ConfirmForm action={recordAllocation} message={`Record this money as sent to the cashier for ${displayDate(day)}?`} className="stack">
            <input type="hidden" name="return_to" value={`/dashboard?tab=allocate&date=${day}`} />
            <input type="hidden" name="business_date" value={day} />
            <p className="tiny">Business date: {displayDate(day)}. Choose a device and its Morning or Night cashier assignment.</p>
            {!shiftOptions.length && <p className="form-warning">No device shifts are assigned yet. Ask your admin to assign a cashier to a Morning or Night shift.</p>}
            <div className="fields">
              <Select label="Device shift" name="device_shift_assignment_id" options={shiftOptions.map((shift) => ({
                value: shift.id,
                label: `${devices.find((device) => device.id === shift.device_id)?.name ?? "Device"} - ${shift.period === "morning" ? "Morning" : "Night"} - ${nameOf(staff, shift.cashier_id)}`,
              }))} />
              <Field label={`Actual date and time sent (${company.timezone})`} name="sent_local" type="datetime-local" required />
              <AllocationAmountFields types={activeTypes} balances={availableBalances} />
            </div>
            <Field label="Reference" name="reference" />
            <div>
              <label htmlFor="allocation_notes">Notes</label>
              <textarea id="allocation_notes" name="notes" />
            </div>
            <button
              className="btn"
              disabled={!shiftOptions.length || !activeTypes.length}
            >
              Record money sent
            </button>
          </ConfirmForm>
        ) : (
          <Empty text="Entries resume when the subscription is active." />
        )}
      </Card>}
      {selectedTab === "history" && <Card title="Confirmed incoming transfers" description="Latest 100 incoming entries.">{completedFunding.length ? <div className="stack">{completedFunding.map(fundingCard)}</div> : <Empty text="No confirmed incoming transfers yet." />}</Card>}
      {selectedTab === "history" && <Card
        title="Money sent to cashiers"
        description="Latest 100 entries. Differences require review."
      >
        {allocationHistoryItems.length ? <AllocationHistoryList items={allocationHistoryItems} /> : <Empty text="No money sent to cashiers yet." />}
      </Card>}
    </div>
  );
}

export async function CashierView({
  supabase,
  actor,
  date,
  tab,
  testDate,
  testShift,
  assignment,
  step,
}: {
  supabase: Client;
  actor: Actor;
  date?: string;
  tab?: string;
  testDate?: string;
  testShift?: "morning" | "night";
  assignment?: string;
  step?: string;
}) {
  if (!tab || tab === "shifts") return <CashierCurrentShift supabase={supabase} actor={actor} testDate={testDate} testShift={testDate ? testShift : undefined} assignmentId={assignment} step={step} />;
  const selectedTab = ["shifts", "allocations", "submit", "reports"].includes(tab ?? "") ? tab! : "shifts";
  const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ? date : null;
  const results = await Promise.all([
    supabase.from("companies").select("*").eq("id", actor.company_id).single(),
    supabase
      .from("balance_types")
      .select("id,name,active")
      .eq("company_id", actor.company_id),
    supabase
      .from("allocations_app")
      .select("*")
      .eq("cashier_id", actor.id)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase.from("acknowledgements").select("*").eq("cashier_id", actor.id),
    selectedDate
      ? supabase.from("daily_reports").select("*").eq("cashier_id", actor.id).eq("business_date", selectedDate).order("submitted_at", { ascending: false })
      : supabase.from("daily_reports").select("*").eq("cashier_id", actor.id).order("submitted_at", { ascending: false }).limit(100),
  ]);
  results.forEach((result) => {
    if (result.error) throw result.error;
  });
  const [
    { data: companyData },
    { data: typeData },
    { data: allocationData },
    { data: ackData },
    { data: reportData },
  ] = results;
  if (!companyData) return <Empty text="Company is unavailable." />;
  const company = companyData as Company;
  const today = selectedDate ?? testDate ?? businessToday(company.timezone);
  const reportIds = rows(reportData).map((r) => r.id);
  const [lineResult, todayResult] = await Promise.all([
    reportIds.length
      ? supabase.from("report_lines_app").select("*").in("report_id", reportIds)
      : Promise.resolve({ data: [] }),
    supabase.from("daily_reports").select("period").eq("cashier_id", actor.id).eq("business_date", today),
  ]);
  if ("error" in lineResult && lineResult.error) throw lineResult.error;
  if (todayResult.error) throw todayResult.error;
  const lineData = lineResult.data;
  const types = rows(typeData) as BalanceType[],
    allocations = rows(allocationData) as Entry[],
    acks = rows(ackData) as Ack[],
    reports = rows(reportData) as Report[],
    lines = rows<unknown>(lineData) as Line[];
  const ownLines = lines.filter((l) =>
      reports.some((r) => r.id === l.report_id),
    ),
    corrections = await getCorrections(
      supabase,
      [...allocations, ...ownLines].map((x) => x.id),
    );
  const cashierTransferEvents = await transferEvents(supabase, [], allocations.map((item) => item.id));
  const senderResult = await supabase.rpc("my_allocation_senders");
  if (senderResult.error) throw senderResult.error;
  const senders = (senderResult.data ?? []) as { allocation_id: string; sender_name: string }[];
  const active = subscriptionActive(company),
    todayReports = todayResult.data;
  const showAllAllocations = date === "all";
  const visibleAllocations = showAllAllocations ? allocations : allocations.filter((entry) =>
    entry.business_date === today || (!acks.some((ack) => ack.allocation_id === entry.id) && transferState(cashierTransferEvents.events,cashierTransferEvents.reviews,"allocation",entry.id).status !== "Confirmed")
  );
  const reportItems = reports.map((r) => {
    const reportLines = ownLines.filter((line) => line.report_id === r.id);
    return {
      id: r.id,
      dateKey: r.business_date,
      date: displayDate(r.business_date),
      shift: r.period === "daily" ? "Daily" : r.period === "morning" ? "Morning" : "Night",
      submittedAt: displayTime(r.submitted_at, company.timezone),
      summary: `${reportLines.length} balance${reportLines.length === 1 ? "" : "s"}`,
      notes: r.notes,
      details: <div className="report-drawer-lines">{reportLines.map((line) => (
        <div className="report-drawer-line" key={line.id}>
          <span>{typeOf(types, line.balance_type_id)}</span>
          <Correct kind="report_line" entry={line} corrections={corrections} timezone={company.timezone}
            enabled={active && r.business_date === businessToday(company.timezone)}
            returnTo={`/dashboard?tab=reports&date=${r.business_date}`} />
        </div>
      ))}</div>,
    };
  });
  const recordedDays = new Set(reports.map((report) => report.business_date));
  const endDay = selectedDate ?? reports.reduce((earliest, report) => report.business_date < earliest ? report.business_date : earliest, today);
  const startDay = selectedDate ?? reports.reduce((latest, report) => report.business_date > latest ? report.business_date : latest, today);
  const missingItems: (CashierReportItem & { dateKey: string })[] = [];
  for (let day = Date.parse(`${startDay}T12:00:00Z`), count = 0; day >= Date.parse(`${endDay}T12:00:00Z`) && count < 100; day -= 86_400_000, count++) {
    const dateKey = new Date(day).toISOString().slice(0, 10);
    if (!recordedDays.has(dateKey)) missingItems.push({ id: `missing-${dateKey}`, dateKey, date: displayDate(dateKey), shift: "No report", submittedAt: "", summary: "No record inputted", notes: "", details: null, missing: true });
  }
  const reportTimeline = [...reportItems, ...missingItems].sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  return (
    <div className="grid">
      <div className="span12"><Link href="/dashboard">← My shift</Link></div>
      {selectedTab === "allocations" && (
      <Card
        title="Transfers to you"
        description={showAllAllocations ? "All recent transfers, across business dates." : `Transfers for ${displayDate(today)} and older transfers still awaiting resolution.`}
        className="span12"
      >
        <p className="tiny">{showAllAllocations ? <Link href="/dashboard?tab=allocations">Show selected day</Link> : <Link href="/dashboard?tab=allocations&date=all">View all transfers to you</Link>}</p>
        {visibleAllocations.length ? (
          <div className="stack">
            {visibleAllocations.map((a) => {
              const ack = acks.find((x) => x.allocation_id === a.id);
              const response = transferState(cashierTransferEvents.events, cashierTransferEvents.reviews, "allocation", a.id);
              const sent = latest(corrections, "allocation", a.id)?.corrected_amount ?? a.amount;
              return (
                <div className="allocation-card" key={a.id}>
                  <div className="allocation-card-head">
                    <div><span className="eyebrow">TRANSFER · {displayDate(a.business_date)}</span><h3>{typeOf(types, a.balance_type_id)}</h3></div>
                    <Correct
                      kind="allocation"
                      entry={a}
                      corrections={corrections}
                      timezone={company.timezone}
                      enabled={false}
                    />
                    <Badge tone={ack?.status === "difference" || response.status === "Problem reported" ? "bad" : ack || response.status === "Confirmed" ? "good" : "warn"}>{ack ? (ack.status === "difference" ? "Problem in previous record" : "Confirmed (previous record)") : response.status}</Badge>
                  </div>
                  {a.reference && <p className="tiny">Ref: {a.reference}</p>}
                  {a.notes && <p className="tiny">{a.notes}</p>}
                  {ack?.note && <p className="tiny">Your note: {ack.note}</p>}
                  {!ack && active && response.status === "Awaiting your confirmation" && <TransferResponse id={a.id} kind="allocation" amount={sent} typeName={typeOf(types,a.balance_type_id)} sender={senders.find((item) => item.allocation_id === a.id)?.sender_name ?? "the confirmer"} returnTo="/dashboard?tab=allocations" />}
                  {response.event?.status === "disputed" && !response.review && <p className="form-warning">Problem reported: {response.event.reason}</p>}
                  {response.review && <p className="tiny">Problem update: {response.review.note}</p>}
                </div>
              );
            })}
          </div>
        ) : (
          <Empty text={showAllAllocations ? "No transfers to you yet." : `No transfers for ${displayDate(today)} or older transfers awaiting resolution.`} />
        )}
      </Card>
      )}
      {selectedTab === "submit" && (
      <Card
        title="Submit daily report"
        description="This daily report is separate from a device shift. To submit a device shift, open Device shifts and enter its reported amounts and closing balances there."
        className="span12"
      >
        {active ? (
          <DailyReportForm
            key={`${today}-${testShift ?? ""}`}
            today={today}
            initialPeriod={testShift}
            types={types.filter((t) => t.active)}
            allTypes={types}
            submittedToday={(todayReports ?? []).map((report) => report.period)}
          />
        ) : (
          <Empty text="Entries resume when the subscription is active." />
        )}
      </Card>
      )}
      {selectedTab === "reports" && (
      <Card
        title="Your reports"
        description={selectedDate ? `Reports for ${displayDate(selectedDate)}.` : "Latest 100 submissions, with days without a record shown too. Choose a date to find an older report."}
        action={<form className="inline report-date-filter" action="/dashboard"><input type="hidden" name="tab" value="reports" /><input aria-label="Find reports for date" name="date" type="date" defaultValue={selectedDate ?? ""} required /><button className="btn secondary small">Find date</button>{selectedDate && <Link className="btn secondary small" href="/dashboard?tab=reports">Recent</Link>}</form>}
      >
        <CashierReportsList items={reportTimeline} />
      </Card>
      )}
      <div className="span12 tiny">
        <Link href="/forgot-password">Need to reset your password?</Link>
      </div>
    </div>
  );
}
