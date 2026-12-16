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
  correctAmount,
  createCompany,
  recordAllocation,
  recordBalanceSnapshot,
  recordFunding,
  recordReceipt,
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
} from "@/lib/format";
import type { Actor } from "@/lib/auth";
import type { AdminSection } from "./screen";
import { createClient } from "@/lib/supabase/server";
import { cents, sameAmount } from "@/lib/money.mjs";
import { AllocationResponse } from "@/components/allocation-response";
import { DailyReportForm } from "@/components/daily-report-form";
import { CashierReportsList } from "@/components/cashier-reports-list";
import { SubmitButton } from "@/components/submit-button";
import { DashboardTabs } from "@/components/dashboard-tabs";
import { InviteStaffForm } from "@/components/invite-staff-form";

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
  created_by: string;
  confirmer_id?: string;
  cashier_id?: string;
  funding_id?: string;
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
const money = (amount: string | number) => String(amount);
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
    .order("created_at", { ascending: false });
  if (error?.code === "42703") {
    const previous = await supabase
      .from("corrections_app")
      .select("id,target_kind,target_id,original_amount,corrected_amount,reason,author_id,created_at")
      .in("target_id", ids)
      .order("created_at", { ascending: false });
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
}: {
  kind: string;
  entry: { id: string; amount: string };
  corrections: Correction[];
  timezone: string;
  enabled: boolean;
  returnTo?: string;
}) {
  const history = corrections.filter(
    (c) => c.target_kind === kind && c.target_id === entry.id,
  );
  const current = history[0]?.corrected_amount ?? entry.amount;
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
          <summary className="open-link">Edit amount and record reason</summary>
          <form
            action={correctAmount}
            className="stack"
            style={{ minWidth: 190, marginTop: 8 }}
          >
            <input type="hidden" name="target_kind" value={kind} />
            <input type="hidden" name="target_id" value={entry.id} />
            {returnTo && (
              <input type="hidden" name="return_to" value={returnTo} />
            )}
            <input
              name="corrected_amount"
              aria-label="Corrected amount"
              placeholder="Corrected amount"
              inputMode="decimal"
              required
            />
            <input
              name="reason"
              aria-label="Correction reason"
              placeholder="Reason (5+ characters)"
              minLength={5}
              required
            />
            <button className="btn small">Save correction</button>
          </form>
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
}: {
  supabase: Client;
  actor: Actor;
  company: Company | null;
  section: AdminSection;
  date?: string;
  cashierId?: string;
  search?: string;
  tab?: string;
}) {
  if (!company) return <Empty text="Company is unavailable." />;
  const logoReady = section === "settings" && Object.hasOwn(company, "logo_path");
  const selected = /^\d{4}-\d{2}-\d{2}$/.test(date ?? "")
    ? date!
    : businessToday(company.timezone);
  const selectedTab = section === "operations"
    ? (["send", "balances", "movement", "transfers", "receipts"].includes(tab ?? "") ? tab! : "send")
    : section === "team"
      ? (tab === "invite" ? "invite" : "members")
      : section === "settings"
        ? (["image", "types", "timezone", "exports"].includes(tab ?? "") ? tab! : "image")
        : section === "cashiers"
          ? (tab === "allocations" ? "allocations" : "reports")
          : "";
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
  const corrections = await getCorrections(
    supabase,
    [...fundings, ...receipts, ...allocations, ...dayLines, ...(snapshots ?? [])].map((x) => x.id),
  );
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
  const missing = cashiers.flatMap((c) =>
    ["morning", "night"]
      .filter(
        (period) =>
          !reports.some((r) => r.cashier_id === c.id && r.period === period),
      )
      .map((period) => `${c.full_name}: ${period}`),
  );
  const differences = acks.filter(
    (a) =>
      a.status === "difference" &&
      allocations.some((x) => x.id === a.allocation_id),
  );
  const pendingAcknowledgements = allocations.filter(
    (entry) => !acks.some((ack) => ack.allocation_id === entry.id),
  ).length;
  const selectedAllocations = selectedCashier
    ? allocations.filter((entry) => entry.cashier_id === selectedCashier.id)
    : [];
  const selectedReports = selectedCashier
    ? reports.filter((report) => report.cashier_id === selectedCashier.id)
    : [];
  return (
    <div className="grid">
      {section === "overview" && (
        <>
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
                <span>Reports submitted</span>
                <strong>{reports.length}</strong>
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
                  {missing.length +
                    pendingAcknowledgements +
                    differences.length}
                </strong>
                <small>Reports and allocations</small>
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
              {missing.length} missing report{missing.length === 1 ? "" : "s"}{" "}
              and {differences.length + pendingAcknowledgements} allocation
              {differences.length + pendingAcknowledgements === 1
                ? ""
                : "s"}{" "}
              needing review.
            </p>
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
                <button className="btn secondary small">View</button>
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
                        {["morning", "night"].map((period) => (
                          <td key={period}>
                            <Badge
                              tone={
                                reports.some(
                                  (r) =>
                                    r.cashier_id === c.id &&
                                    r.period === period,
                                )
                                  ? "good"
                                  : "warn"
                              }
                            >
                              {reports.some(
                                (r) =>
                                  r.cashier_id === c.id && r.period === period,
                              )
                                ? "Submitted"
                                : "Missing"}
                            </Badge>
                          </td>
                        ))}
                        <td>{own.length}</td>
                        <td>
                          {own.some((a) =>
                            acks.some(
                              (k) =>
                                k.allocation_id === a.id &&
                                k.status === "difference",
                            ),
                          ) ? (
                            <Badge tone="bad">Difference</Badge>
                          ) : own.some(
                              (a) =>
                                !acks.some((k) => k.allocation_id === a.id),
                            ) ? (
                            <Badge tone="warn">Awaiting</Badge>
                          ) : (
                            <Badge>Clear</Badge>
                          )}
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
              {missing.length} missing report{missing.length === 1 ? "" : "s"} ·{" "}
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
                  <button className="btn secondary small">View date</button>
                </form>
              </div>
              <div className="detail-metrics">
                <div>
                  <span>Morning report</span>
                  <strong>
                    {selectedReports.some((r) => r.period === "morning")
                      ? "Submitted"
                      : "Missing"}
                  </strong>
                </div>
                <div>
                  <span>Night report</span>
                  <strong>
                    {selectedReports.some((r) => r.period === "night")
                      ? "Submitted"
                      : "Missing"}
                  </strong>
                </div>
                <div>
                  <span>Allocations</span>
                  <strong>{selectedAllocations.length}</strong>
                </div>
              </div>
              <div className="grid">
                {selectedTab === "reports" && <Card
                  title="Daily reports"
                  description="Each balance type is shown under its submitted period."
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
                                  {report.period.toUpperCase()} REPORT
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
                        <Badge tone="warn">Awaiting acknowledgement</Badge>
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
          <DashboardTabs label="Operations sections" active={selectedTab} items={[
            { key: "send", label: "Send funds", href: `/dashboard/operations?date=${selected}&tab=send` },
            { key: "balances", label: "Balances", href: `/dashboard/operations?date=${selected}&tab=balances` },
            { key: "movement", label: "Movement", href: `/dashboard/operations?date=${selected}&tab=movement` },
            { key: "transfers", label: "Transfers", href: `/dashboard/operations?date=${selected}&tab=transfers` },
            { key: "receipts", label: "Receipts", href: `/dashboard/operations?date=${selected}&tab=receipts` },
          ]} />
          <div id="operations" className="span12 section-title section-title-row">
            <div>
              <h2>{displayDate(selected)}</h2>
            </div>
            <form
              className="date-filter"
              action="/dashboard/operations"
            >
              <label htmlFor="operations-date">View another date</label>
              <input type="hidden" name="tab" value={selectedTab} />
              <input
                id="operations-date"
                name="date"
                type="date"
                defaultValue={selected}
              />
              <button className="btn secondary small">View date</button>
            </form>
          </div>
          {selectedTab === "send" && <section className="span12 mini-stats" aria-label="Operations summary">
            <div><span>Funds sent</span><strong>{fundings.length}</strong><small>Transfer records for this date</small></div>
            <div><span>Receipts recorded</span><strong>{receipts.length}</strong><small>Confirmed by your team</small></div>
            <div><span>Awaiting receipt</span><strong>{fundings.filter((f) => !receipts.some((r) => r.funding_id === f.id)).length}</strong><small>Follow up with confirmers</small></div>
          </section>}
          {selectedTab === "send" && <Card
            title="Send funds"
            description="Create a transfer for one confirmer and one balance type."
            className="span12"
          >
            {active ? (
              <form action={recordFunding} className="guided-form">
                <input
                  type="hidden"
                  name="return_to"
                  value={`/dashboard/operations?date=${selected}&tab=send`}
                />
                <div className="form-step"><span className="step-number">1</span><div><h3>Transfer details</h3><p>Choose who receives the funds and what type of balance you are sending.</p></div></div>
                <div className="operation-form-grid">
                  <Field
                    label="Business date"
                    name="business_date"
                    type="date"
                    required
                    defaultValue={selected}
                  />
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
                <div className="form-step"><span className="step-number">2</span><div><h3>Extra details</h3><p>Add a reference or note to help match this transfer later.</p></div></div>
                <div className="operation-form-grid operation-form-grid-extra">
                  <Field label="Reference" name="reference" placeholder="Transfer or transaction reference" />
                  <div className="field">
                  <label htmlFor="funding_notes">Notes</label>
                  <textarea id="funding_notes" name="notes" placeholder="Anything the confirmer should know" />
                  </div>
                </div>
                {(!confirmers.length || !activeTypes.length) && <p className="form-warning">Invite an active confirmer and add a balance type before sending funds.</p>}
                <div className="form-footer"><p>The confirmer will record the amount they actually received.</p><SubmitButton pendingLabel="Recording transfer…" disabled={!confirmers.length || !activeTypes.length}>Record transfer</SubmitButton></div>
              </form>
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
          {selectedTab === "balances" && <Card title="Confirmer starting and closing balances" description={`Balances entered for ${displayDate(selected)}, grouped by shift and balance type.`} className="span12">
            {snapshots === null ? <Empty text="Confirmer balances are not ready yet. Ask the project owner to apply the database update." /> : snapshots.length ? (
              <div className="tablewrap"><table className="table"><thead><tr><th>Confirmer</th><th>Shift</th><th>Balance type</th><th>Stage</th><th>Amount</th><th>Recorded</th></tr></thead><tbody>
                {snapshots.map((snapshot) => <tr key={snapshot.id}>
                  <td>{nameOf(staff, snapshot.confirmer_id)}</td><td>{snapshot.period}</td><td>{typeOf(types, snapshot.balance_type_id)}</td><td>{snapshot.kind === "opening" ? "Starting balance" : "Closing balance"}</td>
                  <td><Correct kind="balance_snapshot" entry={snapshot} corrections={corrections} timezone={company.timezone} enabled={active} returnTo={`/dashboard/operations?date=${selected}&tab=balances`} /></td>
                  <td>{displayTime(snapshot.created_at, company.timezone)}{snapshot.notes && <div className="tiny">{snapshot.notes}</div>}</td>
                </tr>)}
              </tbody></table></div>
            ) : <Empty text="No confirmer balances recorded for this date." />}
          </Card>}
          {selectedTab === "movement" && <Card title="Daily movement by balance type" description="Company totals for the selected date. Amounts stay separate by balance type." className="span12">
            <div className="tablewrap"><table className="table"><thead><tr><th>Balance type</th><th>Sent to confirmers</th><th>Received by confirmers</th><th>Sent to cashiers</th></tr></thead><tbody>
              {types.map((type) => {
                const totalFor = (entries: Entry[], kind: string) => sumAmounts(entries.filter((entry) => entry.balance_type_id === type.id).map((entry) => latest(corrections, kind, entry.id)?.corrected_amount ?? entry.amount));
                return <tr key={type.id}><td><strong>{type.name}</strong></td><td>{totalFor(fundings, "funding")}</td><td>{totalFor(receipts, "receipt")}</td><td>{totalFor(allocations, "allocation")}</td></tr>;
              })}
            </tbody></table></div>
            <p className="tiny">These are recorded movements, not a calculated closing balance.</p>
          </Card>}
          {selectedTab === "transfers" && <Card
            title="Transfers sent"
            description={`Funds recorded for ${displayDate(selected)}. Each transfer stays within its balance type.`}
            className="span12"
          >
            <EntryTable
              entries={fundings}
              kind="funding"
              types={types}
              staff={staff}
              corrections={corrections}
              timezone={company.timezone}
              enabled={active}
              returnTo={`/dashboard/operations?date=${selected}&tab=transfers`}
              extra={(e) => <span>To {nameOf(staff, e.confirmer_id)}</span>}
            />
          </Card>}
          {selectedTab === "receipts" && <Card
            title="Receipts from confirmers"
            description="Compare what was sent with what each confirmer received."
            className="span12"
          >
            <EntryTable
              entries={receipts}
              kind="receipt"
              types={types}
              staff={staff}
              corrections={corrections}
              timezone={company.timezone}
              enabled={active}
              returnTo={`/dashboard/operations?date=${selected}&tab=receipts`}
              extra={(e) => {
                const funding = fundings.find((f) => f.id === e.funding_id);
                if (!funding) return <span>Linked funding</span>;
                const left =
                  latest(corrections, "funding", funding.id)
                    ?.corrected_amount ?? funding.amount;
                const right =
                  latest(corrections, "receipt", e.id)?.corrected_amount ??
                  e.amount;
                return (
                  <Badge tone={sameAmount(left, right) ? "good" : "bad"}>
                    {sameAmount(left, right)
                      ? "Matches funding"
                      : "Difference to review"}
                  </Badge>
                );
              }}
            />
          </Card>}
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
  extra?: (entry: Entry) => React.ReactNode;
}) {
  return entries.length ? (
    <div className="tablewrap">
      <table className="table">
        <thead>
          <tr>
            <th>Date</th>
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
                />
              </td>
              <td>
                {e.reference || "—"}
                <div className="tiny">{e.notes}</div>
              </td>
              <td>
                {extra?.(e) ?? nameOf(staff, e.created_by)}
                <div className="tiny">
                  {displayTime(e.created_at, timezone)}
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
}: {
  supabase: Client;
  actor: Actor;
  date?: string;
  tab?: string;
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
  const snapshots = await getBalanceSnapshots(supabase, actor.company_id!, selectedDate);
  const corrections = await getCorrections(
    supabase,
    [...fundings, ...receipts, ...allocations, ...(snapshots ?? [])].map((x) => x.id),
  );
  const active = subscriptionActive(company),
    today = businessToday(company.timezone),
    cashiers = staff.filter((s) => s.role === "cashier" && s.active),
    activeTypes = types.filter((t) => t.active);
  const selectedTab = (["balances", "funding", "allocate", "history"].includes(tab ?? "") ? tab! : "balances");
  const balanceUrl = selectedDate ? `/dashboard?tab=balances&date=${selectedDate}` : "/dashboard?tab=balances";
  return (
    <div className="grid">
      <DashboardTabs label="Confirmer sections" active={selectedTab} items={[
        { key: "balances", label: "Balances", href: balanceUrl },
        { key: "funding", label: "Assigned funds", href: "/dashboard?tab=funding" },
        { key: "allocate", label: "Allocate", href: "/dashboard?tab=allocate" },
        { key: "history", label: "History", href: "/dashboard?tab=history" },
      ]} />
      {selectedTab === "balances" && <Card title="Your starting and closing balances" description="Record what you held at the start and end of each shift. You can choose an earlier date for a missed entry." className="span12">
        {snapshots === null ? <Empty text="This section is being set up. Please try again after the database update." /> : <>
          <form action="/dashboard" className="date-filter"><input type="hidden" name="tab" value="balances" /><label htmlFor="balance-date-filter">View another date</label><input id="balance-date-filter" type="date" name="date" defaultValue={selectedDate ?? today} /><button className="btn secondary small">View date</button></form>
          {active && <form action={recordBalanceSnapshot} className="guided-form">
            <input type="hidden" name="return_to" value={balanceUrl} />
            <div className="operation-form-grid">
              <Field label="Business date" name="business_date" type="date" required defaultValue={selectedDate ?? today} />
              <Select label="Shift" name="period" options={[{value:"morning",label:"Morning"},{value:"night",label:"Night"}]} />
              <Select label="Balance stage" name="kind" options={[{value:"opening",label:"Starting balance"},{value:"closing",label:"Closing balance"}]} />
              <Select label="Balance type" name="balance_type_id" options={activeTypes.map((t) => ({ value: t.id, label: t.name }))} />
              <Field label="Amount" name="amount" required placeholder="0.00" />
              <Field label="Note (optional)" name="notes" />
            </div>
            <SubmitButton pendingLabel="Saving balance…">Record balance</SubmitButton>
          </form>}
          {snapshots.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Date</th><th>Shift</th><th>Balance type</th><th>Stage</th><th>Amount</th><th>Recorded</th></tr></thead><tbody>
            {snapshots.map((snapshot) => <tr key={snapshot.id}><td>{displayDate(snapshot.business_date)}</td><td>{snapshot.period}</td><td>{typeOf(types, snapshot.balance_type_id)}</td><td>{snapshot.kind === "opening" ? "Starting" : "Closing"}</td><td><Correct kind="balance_snapshot" entry={snapshot} corrections={corrections} timezone={company.timezone} enabled={active} returnTo={balanceUrl} /></td><td>{displayTime(snapshot.created_at, company.timezone)}{snapshot.notes && <div className="tiny">{snapshot.notes}</div>}</td></tr>)}
          </tbody></table></div> : <Empty text="No balances recorded for this date yet." />}
        </>}
      </Card>}
      {selectedTab === "funding" && <Card
        title="Assigned funds"
        description="Record the amount you actually received."
        className="span12"
      >
        {fundings.length ? (
          <div className="stack">
            {fundings.map((f) => {
              const received = receipts.find((r) => r.funding_id === f.id);
              const sent =
                latest(corrections, "funding", f.id)?.corrected_amount ??
                f.amount;
              const got =
                received &&
                (latest(corrections, "receipt", received.id)
                  ?.corrected_amount ??
                  received.amount);
              return (
                <div className="card" style={{ boxShadow: "none" }} key={f.id}>
                  <div className="inline">
                    <strong>
                      {typeOf(types, f.balance_type_id)} {money(sent)}
                    </strong>
                    <span className="tiny">{displayDate(f.business_date)}</span>
                    {received ? (
                      <Badge tone={sameAmount(sent, got!) ? "good" : "bad"}>
                        {sameAmount(sent, got!) ? "Matched" : "Difference"}
                      </Badge>
                    ) : (
                      <Badge tone="warn">Awaiting receipt</Badge>
                    )}
                  </div>
                  {f.reference && <p className="tiny">Ref: {f.reference}</p>}
                  {f.notes && <p className="tiny">{f.notes}</p>}
                  {received ? (
                    <p className="tiny">
                      Received {money(got!)} ·{" "}
                      {displayTime(received.created_at, company.timezone)}
                    </p>
                  ) : active ? (
                    <form
                      action={recordReceipt}
                      className="fields"
                      style={{ marginTop: 12 }}
                    >
                      <input type="hidden" name="return_to" value="/dashboard?tab=funding" />
                      <input type="hidden" name="funding_id" value={f.id} />
                      <input
                        type="hidden"
                        name="balance_type_id"
                        value={f.balance_type_id}
                      />
                      <Field
                        label="Received date"
                        name="business_date"
                        type="date"
                        defaultValue={today}
                        required
                      />
                      <Field label="Actual amount" name="amount" required />
                      <Field label="Reference" name="reference" />
                      <Field label="Notes" name="notes" />
                      <button className="btn">Record receipt</button>
                    </form>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <Empty text="No funds assigned yet." />
        )}
      </Card>}
      {selectedTab === "allocate" && <Card
        title="Allocate to cashier"
        description="Cashiers confirm receipt themselves."
        className="span12"
      >
        {active ? (
          <form action={recordAllocation} className="stack">
            <input type="hidden" name="return_to" value="/dashboard?tab=history" />
            <div className="fields">
              <Field
                label="Business date"
                name="business_date"
                type="date"
                defaultValue={today}
                required
              />
              <Select
                label="Cashier"
                name="cashier_id"
                options={cashiers.map((s) => ({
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
              <Field label="Amount" name="amount" required placeholder="0.00" />
            </div>
            <Field label="Reference" name="reference" />
            <div>
              <label htmlFor="allocation_notes">Notes</label>
              <textarea id="allocation_notes" name="notes" />
            </div>
            <button
              className="btn"
              disabled={!cashiers.length || !activeTypes.length}
            >
              Record allocation
            </button>
          </form>
        ) : (
          <Empty text="Entries resume when the subscription is active." />
        )}
      </Card>}
      {selectedTab === "history" && <Card
        title="Allocation history"
        description="Latest 100 entries. Differences require review."
      >
        <EntryTable
          entries={allocations}
          kind="allocation"
          types={types}
          staff={staff}
          corrections={corrections}
          timezone={company.timezone}
          enabled={active}
          extra={(e) => {
            const a = acks.find((x) => x.allocation_id === e.id);
            return (
              <span>
                To {nameOf(staff, e.cashier_id)} ·{" "}
                {a ? (
                  <Badge tone={a.status === "difference" ? "bad" : "good"}>
                    {a.status}
                  </Badge>
                ) : (
                  <Badge tone="warn">Awaiting</Badge>
                )}
                {a?.note && <div className="tiny">{a.note}</div>}
              </span>
            );
          }}
        />
      </Card>}
    </div>
  );
}

export async function CashierView({
  supabase,
  actor,
  date,
  tab,
}: {
  supabase: Client;
  actor: Actor;
  date?: string;
  tab?: string;
}) {
  const selectedTab = tab === "submit" || tab === "reports" ? tab : "allocations";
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
  const today = businessToday(company.timezone);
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
  const active = subscriptionActive(company),
    todayReports = todayResult.data;
  const pendingAllocations = allocations.filter((entry) => !acks.some((ack) => ack.allocation_id === entry.id)).length;
  return (
    <div className="grid">
      <DashboardTabs label="Cashier sections" active={selectedTab} items={[
        { key: "allocations", label: "Allocations", href: "/dashboard?tab=allocations", count: pendingAllocations },
        { key: "submit", label: "New report", href: "/dashboard?tab=submit" },
        { key: "reports", label: "Your reports", href: selectedDate ? `/dashboard?tab=reports&date=${selectedDate}` : "/dashboard?tab=reports" },
      ]} />
      {selectedTab === "allocations" && (
      <Card
        title="Your allocations"
        description="Review each amount sent to you and confirm what you received."
        className="span12"
      >
        {allocations.length ? (
          <div className="stack">
            {allocations.map((a) => {
              const ack = acks.find((x) => x.allocation_id === a.id);
              return (
                <div className="allocation-card" key={a.id}>
                  <div className="allocation-card-head">
                    <div><span className="eyebrow">ALLOCATION · {displayDate(a.business_date)}</span><h3>{typeOf(types, a.balance_type_id)}</h3></div>
                    <Correct
                      kind="allocation"
                      entry={a}
                      corrections={corrections}
                      timezone={company.timezone}
                      enabled={false}
                    />
                    {ack ? (
                      <Badge
                        tone={ack.status === "difference" ? "bad" : "good"}
                      >
                        {ack.status}
                      </Badge>
                    ) : (
                      <Badge tone="warn">Awaiting your response</Badge>
                    )}
                  </div>
                  {a.reference && <p className="tiny">Ref: {a.reference}</p>}
                  {a.notes && <p className="tiny">{a.notes}</p>}
                  {ack?.note && <p className="tiny">Your note: {ack.note}</p>}
                  {!ack && active && <AllocationResponse allocationId={a.id} />}
                </div>
              );
            })}
          </div>
        ) : (
          <Empty text="No allocations yet." />
        )}
      </Card>
      )}
      {selectedTab === "submit" && (
      <Card
        title="Submit daily report"
        description="Choose a day and shift, then enter an amount for every balance type."
        className="span12"
      >
        {active ? (
          <DailyReportForm
            today={today}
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
        description={selectedDate ? `Reports for ${displayDate(selectedDate)}.` : "Latest 100 submissions. Choose a date to find an older report."}
        action={<form className="inline report-date-filter" action="/dashboard"><input type="hidden" name="tab" value="reports" /><input aria-label="Find reports for date" name="date" type="date" defaultValue={selectedDate ?? ""} required /><button className="btn secondary small">Find date</button>{selectedDate && <Link className="btn secondary small" href="/dashboard?tab=reports">Recent</Link>}</form>}
      >
        {reports.length ? (
          <CashierReportsList items={reports.map((r) => {
            const reportLines = ownLines.filter((line) => line.report_id === r.id);
            return {
              id: r.id,
              date: displayDate(r.business_date),
              shift: r.period === "morning" ? "Morning" : "Night",
              submittedAt: displayTime(r.submitted_at, company.timezone),
              summary: `${reportLines.length} balance${reportLines.length === 1 ? "" : "s"}`,
              notes: r.notes,
              details: <div className="report-drawer-lines">{reportLines.map((line) => (
                <div className="report-drawer-line" key={line.id}>
                  <span>{typeOf(types, line.balance_type_id)}</span>
                  <Correct
                    kind="report_line"
                    entry={line}
                    corrections={corrections}
                    timezone={company.timezone}
                    enabled={active && r.business_date === today}
                    returnTo={`/dashboard?tab=reports&date=${r.business_date}`}
                  />
                </div>
              ))}</div>,
            };
          })} />
        ) : (
          <Empty text="No reports submitted yet." />
        )}
      </Card>
      )}
      <div className="span12 tiny">
        <Link href="/forgot-password">Need to reset your password?</Link>
      </div>
    </div>
  );
}
