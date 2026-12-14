import Link from "next/link";
import {
  acknowledge,
  addBalanceType,
  changeSubscription,
  correctAmount,
  createCompany,
  inviteStaff,
  recordAllocation,
  recordFunding,
  recordReceipt,
  setTimezone,
  submitReport,
  toggleBalanceType,
  toggleStaff,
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
import { createClient } from "@/lib/supabase/server";
import { sameAmount } from "@/lib/money.mjs";

type Client = Awaited<ReturnType<typeof createClient>>;
type Company = {
  id: string;
  name: string;
  contact_email: string;
  timezone: string;
  subscription_status: string;
  subscription_starts_on: string | null;
  subscription_ends_on: string | null;
  internal_notes: string;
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
type Correction = {
  id: string;
  target_kind: string;
  target_id: string;
  original_amount: string;
  corrected_amount: string;
  reason: string;
  author_id: string;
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

async function getCorrections(supabase: Client, ids: string[]) {
  if (!ids.length) return [] as Correction[];
  const { data, error } = await supabase
    .from("corrections_app")
    .select(
      "id,target_kind,target_id,original_amount,corrected_amount,reason,author_id,created_at",
    )
    .in("target_id", ids)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return rows(data) as Correction[];
}
function Correct({
  kind,
  entry,
  corrections,
  timezone,
  enabled,
}: {
  kind: string;
  entry: { id: string; amount: string };
  corrections: Correction[];
  timezone: string;
  enabled: boolean;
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
                {c.reason} · {displayTime(c.created_at, timezone)}
              </p>
            ))}
          </div>
        </details>
      )}
      {enabled && (
        <details>
          <summary className="tiny">Correct amount</summary>
          <form
            action={correctAmount}
            className="stack"
            style={{ minWidth: 190, marginTop: 8 }}
          >
            <input type="hidden" name="target_kind" value={kind} />
            <input type="hidden" name="target_id" value={entry.id} />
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

export async function PlatformView({ supabase }: { supabase: Client }) {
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
      <Card
        title="Companies"
        description="Company and subscription details only"
        className="span8"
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
      </Card>
      <Card
        title="Create company"
        description="An invitation is sent to the first company admin."
        className="span4"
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
      </Card>
      <Card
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
      </Card>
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
    <div className="grid" style={{ marginTop: 16 }}>
      <Card
        title="Subscription history"
        description="Most recent 30 changes, with author and timestamp."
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
  date,
}: {
  supabase: Client;
  actor: Actor;
  date?: string;
}) {
  const { data: companyData, error: companyError } = await supabase
    .from("companies")
    .select(
      "id,name,contact_email,timezone,subscription_status,subscription_starts_on,subscription_ends_on,internal_notes",
    )
    .eq("id", actor.company_id)
    .single();
  if (companyError) throw companyError;
  if (!companyData) return <Empty text="Company is unavailable." />;
  const company = companyData as Company;
  const selected = /^\d{4}-\d{2}-\d{2}$/.test(date ?? "")
    ? date!
    : businessToday(company.timezone);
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
    supabase
      .from("fundings_app")
      .select("*")
      .eq("company_id", actor.company_id)
      .eq("business_date", selected)
      .order("created_at", { ascending: false }),
    supabase
      .from("receipts_app")
      .select("*")
      .eq("company_id", actor.company_id)
      .eq("business_date", selected)
      .order("created_at", { ascending: false }),
    supabase
      .from("allocations_app")
      .select("*")
      .eq("company_id", actor.company_id)
      .eq("business_date", selected)
      .order("created_at", { ascending: false }),
    supabase
      .from("daily_reports")
      .select("*")
      .eq("company_id", actor.company_id)
      .eq("business_date", selected),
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
  const reportIds = rows(reportData).map((r) => r.id),
    allocationIds = rows(allocationData).map((a) => a.id);
  const [ackResult, lineResult] = await Promise.all([
    allocationIds.length
      ? supabase
          .from("acknowledgements")
          .select("*")
          .in("allocation_id", allocationIds)
      : Promise.resolve({ data: [] }),
    reportIds.length
      ? supabase.from("report_lines_app").select("*").in("report_id", reportIds)
      : Promise.resolve({ data: [] }),
  ]);
  if ("error" in ackResult && ackResult.error) throw ackResult.error;
  if ("error" in lineResult && lineResult.error) throw lineResult.error;
  const ackData = ackResult.data,
    lineData = lineResult.data;
  const staff = rows(staffData) as Staff[],
    types = rows(typeData) as BalanceType[],
    fundings = rows(fundingData) as Entry[],
    receipts = rows(receiptData) as Entry[],
    allocations = rows(allocationData) as Entry[],
    acks = rows<unknown>(ackData) as Ack[],
    reports = rows(reportData) as Report[],
    lines = rows<unknown>(lineData) as Line[];
  const dayLines = lines.filter((l) =>
    reports.some((r) => r.id === l.report_id),
  );
  const corrections = await getCorrections(
    supabase,
    [...fundings, ...receipts, ...allocations, ...dayLines].map((x) => x.id),
  );
  const active = subscriptionActive(company);
  const activeTypes = types.filter((t) => t.active),
    confirmers = staff.filter((s) => s.role === "confirmer" && s.active),
    cashiers = staff.filter((s) => s.role === "cashier" && s.active);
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
  return (
    <div className="grid">
      <Card
        title="Day view"
        description={`Business date in ${company.timezone}`}
        action={
          <form className="inline">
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
            New entries are paused. History and CSV exports remain available.
          </div>
        )}
        <div className="tablewrap">
          <table className="table">
            <thead>
              <tr>
                <th>Cashier</th>
                <th>Morning</th>
                <th>Night</th>
                <th>Allocations</th>
                <th>Receipt status</th>
              </tr>
            </thead>
            <tbody>
              {cashiers.map((c) => {
                const own = allocations.filter((a) => a.cashier_id === c.id);
                return (
                  <tr key={c.id}>
                    <td>
                      <strong>{c.full_name}</strong>
                    </td>
                    {["morning", "night"].map((period) => (
                      <td key={period}>
                        <Badge
                          tone={
                            reports.some(
                              (r) =>
                                r.cashier_id === c.id && r.period === period,
                            )
                              ? "good"
                              : "warn"
                          }
                        >
                          {reports.some(
                            (r) => r.cashier_id === c.id && r.period === period,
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
                          (a) => !acks.some((k) => k.allocation_id === a.id),
                        ) ? (
                        <Badge tone="warn">Awaiting</Badge>
                      ) : (
                        <Badge>Clear</Badge>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {cashiers.length === 0 && (
          <Empty text="Invite a cashier to start daily reporting." />
        )}
        <p className="tiny">
          {missing.length} missing report{missing.length === 1 ? "" : "s"} ·{" "}
          {differences.length} flagged allocation
          {differences.length === 1 ? "" : "s"}
        </p>
      </Card>
      <Card
        title="Send funds to confirmer"
        description="Record each balance type separately."
        className="span5"
      >
        {active ? (
          <form action={recordFunding} className="stack">
            <div className="fields">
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
              <Field label="Amount" name="amount" required placeholder="0.00" />
            </div>
            <Field label="Reference (optional)" name="reference" />
            <div>
              <label htmlFor="funding_notes">Notes</label>
              <textarea id="funding_notes" name="notes" />
            </div>
            <button
              className="btn"
              disabled={!confirmers.length || !activeTypes.length}
            >
              Record transfer
            </button>
          </form>
        ) : (
          <Empty text="Entries resume when the subscription is active." />
        )}
      </Card>
      <Card
        title="Staff"
        description="Invite and manage access to this company."
        className="span7"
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
                      <strong>{s.full_name}</strong>
                      <div className="tiny">{s.email}</div>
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
                          <input type="hidden" name="staff_id" value={s.id} />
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
        <hr className="divider" />
        <h2>Invite staff</h2>
        <form action={inviteStaff} className="fields" style={{ marginTop: 12 }}>
          <Field label="Full name" name="full_name" required />
          <Field label="Email" name="email" type="email" required />
          <Select
            label="Role"
            name="role"
            options={[
              { value: "company_admin", label: "Company admin" },
              { value: "confirmer", label: "Confirmer" },
              { value: "cashier", label: "Cashier" },
            ]}
          />
          <div className="field" style={{ alignSelf: "end" }}>
            <button className="btn">Send invitation</button>
          </div>
        </form>
      </Card>
      <Card
        title="Transfers and receipts"
        description="Amounts stay within their balance type."
      >
        <EntryTable
          entries={fundings}
          kind="funding"
          types={types}
          staff={staff}
          corrections={corrections}
          timezone={company.timezone}
          enabled={active}
          extra={(e) => <span>To {nameOf(staff, e.confirmer_id)}</span>}
        />
        <hr className="divider" />
        <h2>Confirmer receipts</h2>
        <EntryTable
          entries={receipts}
          kind="receipt"
          types={types}
          staff={staff}
          corrections={corrections}
          timezone={company.timezone}
          enabled={active}
          extra={(e) => {
            const funding = fundings.find((f) => f.id === e.funding_id);
            if (!funding) return <span>Linked funding</span>;
            const left =
              latest(corrections, "funding", funding.id)?.corrected_amount ??
              funding.amount;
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
      </Card>
      <Card
        title="Cashier allocations"
        description="Sent and received are tracked separately."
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
            const ack = acks.find((a) => a.allocation_id === e.id);
            return (
              <div>
                To {nameOf(staff, e.cashier_id)} ·{" "}
                {ack ? (
                  <Badge tone={ack.status === "difference" ? "bad" : "good"}>
                    {ack.status}
                  </Badge>
                ) : (
                  <Badge tone="warn">Awaiting acknowledgement</Badge>
                )}
                {ack?.note && <div className="tiny">{ack.note}</div>}
              </div>
            );
          }}
        />
      </Card>
      <Card
        title="Cashier reports"
        description="Submitted values and any visible corrections."
      >
        {reports.length ? (
          <div className="stack">
            {reports.map((r) => (
              <div key={r.id} className="card" style={{ boxShadow: "none" }}>
                <div className="inline">
                  <strong>{nameOf(staff, r.cashier_id)}</strong>
                  <Badge>{r.period}</Badge>
                  <span className="tiny">
                    {displayTime(r.submitted_at, company.timezone)}
                  </span>
                </div>
                {r.notes && <p className="tiny">{r.notes}</p>}
                <div className="tablewrap">
                  <table className="table">
                    <tbody>
                      {dayLines
                        .filter((l) => l.report_id === r.id)
                        .map((l) => (
                          <tr key={l.id}>
                            <td>{typeOf(types, l.balance_type_id)}</td>
                            <td>
                              <Correct
                                kind="report_line"
                                entry={l}
                                corrections={corrections}
                                timezone={company.timezone}
                                enabled={active}
                              />
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <Empty text="No reports for this date." />
        )}
      </Card>
      <Card title="Balance types and settings" className="span6">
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
                <input type="hidden" name="active" value={String(!t.active)} />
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
          <hr className="divider" />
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
        </div>
      </Card>
      <Card
        title="Export records"
        description="CSV files contain this company’s records only."
        className="span6"
      >
        <ExportLinks />
        <p className="tiny">
          Keep exported files secure. Database backups require a separate
          production plan.
        </p>
      </Card>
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
  extra,
}: {
  entries: Entry[];
  kind: string;
  types: BalanceType[];
  staff: Staff[];
  corrections: Correction[];
  timezone: string;
  enabled: boolean;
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
}: {
  supabase: Client;
  actor: Actor;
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
  const corrections = await getCorrections(
    supabase,
    [...fundings, ...receipts, ...allocations].map((x) => x.id),
  );
  const active = subscriptionActive(company),
    today = businessToday(company.timezone),
    cashiers = staff.filter((s) => s.role === "cashier" && s.active),
    activeTypes = types.filter((t) => t.active);
  return (
    <div className="grid">
      <Card
        title="Assigned funds"
        description="Record the amount you actually received."
        className="span7"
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
      </Card>
      <Card
        title="Allocate to cashier"
        description="Cashiers confirm receipt themselves."
        className="span5"
      >
        {active ? (
          <form action={recordAllocation} className="stack">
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
      </Card>
      <Card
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
      </Card>
    </div>
  );
}

export async function CashierView({
  supabase,
  actor,
}: {
  supabase: Client;
  actor: Actor;
}) {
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
    supabase
      .from("daily_reports")
      .select("*")
      .eq("cashier_id", actor.id)
      .order("submitted_at", { ascending: false })
      .limit(100),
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
  const reportIds = rows(reportData).map((r) => r.id);
  const lineResult = reportIds.length
    ? await supabase
        .from("report_lines_app")
        .select("*")
        .in("report_id", reportIds)
    : { data: [] };
  if ("error" in lineResult && lineResult.error) throw lineResult.error;
  const lineData = lineResult.data;
  if (!companyData) return <Empty text="Company is unavailable." />;
  const company = companyData as Company,
    types = rows(typeData) as BalanceType[],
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
    today = businessToday(company.timezone);
  return (
    <div className="grid">
      <Card
        title="Your allocations"
        description="Acknowledge the amount received, or flag a difference."
        className="span7"
      >
        {allocations.length ? (
          <div className="stack">
            {allocations.map((a) => {
              const ack = acks.find((x) => x.allocation_id === a.id);
              return (
                <div className="card" style={{ boxShadow: "none" }} key={a.id}>
                  <div className="inline">
                    <strong>{typeOf(types, a.balance_type_id)}</strong>
                    <Correct
                      kind="allocation"
                      entry={a}
                      corrections={corrections}
                      timezone={company.timezone}
                      enabled={false}
                    />
                    <span className="tiny">{displayDate(a.business_date)}</span>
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
                  {!ack && active && (
                    <form
                      action={acknowledge}
                      className="fields"
                      style={{ marginTop: 12 }}
                    >
                      <input type="hidden" name="allocation_id" value={a.id} />
                      <Select
                        label="Status"
                        name="status"
                        options={[
                          { value: "received", label: "Received in full" },
                          {
                            value: "difference",
                            label: "Difference to review",
                          },
                        ]}
                      />
                      <Field
                        label="Note (required for difference)"
                        name="note"
                      />
                      <button className="btn">Save response</button>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <Empty text="No allocations yet." />
        )}
      </Card>
      <Card
        title="Submit daily report"
        description="Enter each balance type independently."
        className="span5"
      >
        {active ? (
          <form action={submitReport} className="stack">
            <div className="fields">
              <Field
                label="Business date"
                name="business_date"
                type="date"
                defaultValue={today}
                required
              />
              <Select
                label="Period"
                name="period"
                options={[
                  { value: "morning", label: "Morning" },
                  { value: "night", label: "Night" },
                ]}
              />
            </div>
            {types
              .filter((t) => t.active)
              .map((t) => (
                <div key={t.id}>
                  <input type="hidden" name="type_id" value={t.id} />
                  <label htmlFor={`amount-${t.id}`}>{t.name} amount</label>
                  <input
                    id={`amount-${t.id}`}
                    name="line_amount"
                    inputMode="decimal"
                    placeholder="0.00"
                    required
                  />
                </div>
              ))}
            <div>
              <label htmlFor="report_notes">Notes</label>
              <textarea id="report_notes" name="notes" />
            </div>
            <button className="btn" disabled={!types.some((t) => t.active)}>
              Submit report
            </button>
            <p className="tiny">
              Reports are immutable after submission. Use a visible correction
              for a changed amount.
            </p>
          </form>
        ) : (
          <Empty text="Entries resume when the subscription is active." />
        )}
      </Card>
      <Card title="Your reports" description="Latest 100 submissions.">
        {reports.length ? (
          <div className="grid">
            {reports.map((r) => (
              <div
                className="card span6"
                style={{ boxShadow: "none" }}
                key={r.id}
              >
                <div className="inline">
                  <strong>{displayDate(r.business_date)}</strong>
                  <Badge>{r.period}</Badge>
                  <span className="tiny">
                    {displayTime(r.submitted_at, company.timezone)}
                  </span>
                </div>
                {r.notes && <p className="tiny">{r.notes}</p>}
                <div className="tablewrap">
                  <table className="table">
                    <tbody>
                      {ownLines
                        .filter((l) => l.report_id === r.id)
                        .map((l) => (
                          <tr key={l.id}>
                            <td>{typeOf(types, l.balance_type_id)}</td>
                            <td>
                              <Correct
                                kind="report_line"
                                entry={l}
                                corrections={corrections}
                                timezone={company.timezone}
                                enabled={active}
                              />
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <Empty text="No reports submitted yet." />
        )}
      </Card>
      <div className="span12 tiny">
        <Link href="/forgot-password">Need to reset your password?</Link>
      </div>
    </div>
  );
}
