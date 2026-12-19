import Link from "next/link";
import { ArrowLeft, ArrowRight, Clock3 } from "lucide-react";
import { Badge, Card, Empty } from "@/components/ui";
import type { Actor } from "@/lib/auth";
import { displayDate, displayTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { formatAmount } from "@/lib/amount-format";

type Client = Awaited<ReturnType<typeof createClient>>;
type Details = Record<string, unknown>;
type Activity = {
  id: string;
  action: string;
  actor_id: string;
  affected_actor_id: string | null;
  subject_id: string | null;
  details: Details;
  created_at: string;
};

const staffActions = [
  "funding.created", "receipt.created", "allocation.created",
  "allocation.acknowledged", "report.submitted", "report.line.recorded",
  "balance.opening.recorded", "balance.closing.recorded", "record.corrected",
  "device.shift_assigned", "device.shift_reassigned", "device.opening_submitted", "device.shift_reviewed", "device.closing_submitted", "device.report_submitted", "device.report_corrected",
  "transfer.initial_balance_set", "transfer.initial_balance_corrected", "transfer.confirmed", "transfer.disputed", "transfer.problem_reviewed",
];

const value = (details: Details, key: string) =>
  typeof details[key] === "string" ? (details[key] as string) : "";

function description(event: Activity, actor: Actor, typeNames: Map<string, string>) {
  const details = event.details ?? {};
  const editor = value(details, "actor_name") || (event.actor_id === actor.id ? "You" : "A team member");
  const recipient = value(details, "affected_name");
  const amount = formatAmount(value(details, "amount"));
  const type = typeNames.get(value(details, "balance_type_id")) ?? "balance";
  const businessDate = value(details, "business_date");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(businessDate) ? displayDate(businessDate) : "";
  const period = value(details, "period");
  const target = value(details, "target_kind").replaceAll("_", " ");
  const extra: string[] = [];
  if (amount) extra.push(`${type}: ${amount}`);
  if (date) extra.push(date);
  if (period && period !== "daily") extra.push(`${period} shift`);

  switch (event.action) {
    case "balance.opening.recorded":
    case "balance.closing.recorded":
      return { title: `${editor} recorded a ${event.action.includes("opening") ? "starting" : "closing"} balance${recipient ? ` for ${recipient}` : ""}`, subtitle: extra.join(" · "), meta: value(details, "notes"), tone: "neutral" as const };
    case "record.corrected":
      return {
        title: `${editor} corrected ${target || "a record"}${recipient ? ` for ${recipient}` : ""}`,
        subtitle: `${formatAmount(value(details, "before"))} → ${formatAmount(value(details, "after"))}${value(details, "reason") ? ` · ${value(details, "reason")}` : ""}`,
        meta: [date, period && period !== "daily" && `${period} shift`].filter(Boolean).join(" · "),
        tone: "warn" as const,
      };
    case "transfer.confirmed":
      return { title: `${editor} confirmed a transfer`, subtitle: "", meta: "", tone: "good" as const };
    case "transfer.disputed":
      return { title: `${editor} reported a transfer problem`, subtitle: value(details, "reason"), meta: "", tone: "warn" as const };
    case "transfer.problem_reviewed":
      return { title: `${editor} addressed a transfer problem`, subtitle: value(details, "note"), meta: "", tone: "neutral" as const };
    case "transfer.initial_balance_corrected":
      return { title: `${editor} corrected an initial balance`, subtitle: `${formatAmount(value(details, "before"))} -> ${formatAmount(value(details, "after"))} - ${value(details, "reason")}`, meta: "", tone: "warn" as const };
    case "device.report_corrected":
      return { title: `${editor} corrected ${value(details, "label") || "a report amount"}`, subtitle: `${formatAmount(value(details, "before"))} -> ${formatAmount(value(details, "after"))} ? ${value(details, "reason")}`, meta: "", tone: "warn" as const };
    case "device.shift_review_reopened":
      return { title: `${editor} reopened a shift after correcting its report`, subtitle: value(details, "reason"), meta: "", tone: "warn" as const };
    case "report.submitted":
      return { title: `${editor} submitted a ${period || "daily"} report`, subtitle: date, meta: "", tone: "good" as const };
    case "report.line.recorded":
      return { title: `${editor} recorded a ${type} balance`, subtitle: amount, meta: [date, period].filter(Boolean).join(" · "), tone: "neutral" as const };
    case "funding.created":
      return { title: `${editor} recorded money sent${recipient ? ` to ${recipient}` : " to a confirmer"}`, subtitle: extra.join(" · "), meta: "", tone: "neutral" as const };
    case "receipt.created":
      return { title: `${editor} recorded funds received`, subtitle: extra.join(" · "), meta: "", tone: "neutral" as const };
    case "allocation.created":
      return { title: `${editor} recorded money sent${recipient ? ` to ${recipient}` : " to a cashier"}`, subtitle: extra.join(" · "), meta: "", tone: "neutral" as const };
    case "allocation.acknowledged":
      return { title: `${editor} responded to money sent to a cashier`, subtitle: `${value(details, "status").replaceAll("_", " ")}${value(details, "note") ? ` · ${value(details, "note")}` : ""}`, meta: date, tone: "neutral" as const };
    case "staff.invited":
      return { title: `${editor} invited ${recipient || "a team member"}`, subtitle: value(details, "role").replaceAll("_", " "), meta: "", tone: "neutral" as const };
    case "staff.deactivated":
    case "staff.reactivated":
      return { title: `${editor} ${event.action === "staff.deactivated" ? "deactivated" : "reactivated"} ${recipient || "a team member"}`, subtitle: "", meta: "", tone: "warn" as const };
    case "balance_type.created":
    case "balance_type.updated":
      return { title: `${editor} ${event.action === "balance_type.created" ? "added" : "updated"} ${value(details, "name") || "a balance type"}`, subtitle: "", meta: "", tone: "neutral" as const };
    case "company.updated":
      return { title: `${editor} updated company settings`, subtitle: value(details, "subscription_status") || value(details, "timezone"), meta: "", tone: "neutral" as const };
    case "company.created":
      return { title: `${editor} created a company`, subtitle: value(details, "name"), meta: "", tone: "neutral" as const };
    default:
      return { title: `${editor} ${event.action.replaceAll(".", " ").replaceAll("_", " ")}`, subtitle: "", meta: "", tone: "neutral" as const };
  }
}

export async function ActivityView({
  supabase,
  actor,
  page,
  cashierId,
}: {
  supabase: Client;
  actor: Actor;
  page?: string;
  cashierId?: string;
}) {
  const pageNumber = /^\d+$/.test(page ?? "") ? Math.min(Number(page), 10000) : 0;
  const pageSize = 50;
  const filterId = actor.role === "company_admin" && /^[0-9a-f-]{36}$/i.test(cashierId ?? "") ? cashierId : null;
  let query = supabase
    .from("audit_events")
    .select("id,action,actor_id,affected_actor_id,subject_id,details,created_at", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(pageNumber * pageSize, (pageNumber + 1) * pageSize - 1);
  query = actor.company_id ? query.eq("company_id", actor.company_id) : query.is("company_id", null);
  if (filterId) query = query.eq("affected_actor_id", filterId);
  if (actor.role === "cashier" || actor.role === "confirmer") query = query.in("action", staffActions);
  const [activityResult, companyResult, typesResult] = await Promise.all([
    query,
    actor.company_id
      ? supabase.from("companies").select("timezone").eq("id", actor.company_id).single()
      : Promise.resolve({ data: { timezone: "Africa/Lagos" }, error: null }),
    actor.company_id
      ? supabase.from("balance_types").select("id,name").eq("company_id", actor.company_id)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (activityResult.error?.code === "42703")
    return <Card title="Activity history" description="A database update is needed." className="span12"><Empty text="Activity is not ready yet. Ask the project owner to apply the activity database update." /></Card>;
  if (activityResult.error) throw activityResult.error;
  if (companyResult.error) throw companyResult.error;
  if (typesResult.error) throw typesResult.error;
  const events = (activityResult.data ?? []) as Activity[];
  const total = activityResult.count ?? 0;
  const timezone = companyResult.data?.timezone ?? "Africa/Lagos";
  const typeNames = new Map((typesResult.data ?? []).map((type) => [type.id, type.name]));
  const filter = filterId ? `&cashier=${filterId}` : "";

  return (
    <div className="grid">
      <div className="span12 activity-heading">
        <div><span className="eyebrow">RECORD HISTORY</span><h2>Activity and edits</h2><p>Every entry shows when it happened and who made the change. Corrections keep the original amount visible.</p></div>
        {filterId && <Link className="btn secondary small" href="/dashboard/activity">Show all activity</Link>}
      </div>
      <Card title={filterId ? "Cashier activity" : "Recent activity"} description={`${total} recorded event${total === 1 ? "" : "s"} · newest first`} className="span12">
        {events.length ? (
          <ol className="activity-list">
            {events.map((event) => {
              const item = description(event, actor, typeNames);
              return (
                <li key={event.id} className="activity-item">
                  <span className={`activity-dot ${item.tone}`} aria-hidden="true"><Clock3 size={16} /></span>
                  <div><div className="activity-item-title"><strong>{item.title}</strong><Badge tone={item.tone}>{event.action === "record.corrected" ? "Edit" : "Recorded"}</Badge></div>{item.subtitle && <p>{item.subtitle}</p>}{item.meta && <small>{item.meta}</small>}
                    {actor.role === "company_admin" && event.action === "device.shift_reviewed" && Boolean(event.details.balance_reviews) && typeof event.details.balance_reviews === "object" && !Array.isArray(event.details.balance_reviews) && <details><summary>Reviewed balances and notes</summary>{Object.entries(event.details.balance_reviews as Record<string, unknown>).map(([id, raw]) => { const review = raw && typeof raw === "object" ? raw as Details : {}; return <p key={id}>{typeNames.get(id) ?? "Balance"}: expected {String(review.expected ?? "unavailable")}, actual {String(review.actual ?? "unavailable")}{typeof review.note === "string" && review.note && ` — ${review.note}`}</p>; })}</details>}
                    {actor.role === "company_admin" && event.action === "device.shift_review_reopened" && Array.isArray(event.details.previous_review) && <details><summary>Previous approval</summary>{event.details.previous_review.map((raw, index) => { const review = raw && typeof raw === "object" ? raw as Details : {}; const id = value(review, "balance_type_id"); return <p key={id || index}>{typeNames.get(id) ?? "Balance"}: expected {String(review.expected_closing ?? "unavailable")}, actual {String(review.actual_closing ?? "unavailable")}{typeof review.review_note === "string" && review.review_note && ` — ${review.review_note}`}</p>; })}</details>}
                  </div>
                  <time dateTime={event.created_at}>{displayTime(event.created_at, timezone)}</time>
                </li>
              );
            })}
          </ol>
        ) : <Empty text={pageNumber ? "No more activity on this page." : "No activity has been recorded yet."} />}
        {(pageNumber > 0 || (pageNumber + 1) * pageSize < total) && (
          <nav className="activity-pagination" aria-label="Activity pages">
            {pageNumber > 0 ? <Link className="btn secondary small" href={`/dashboard/activity?page=${pageNumber - 1}${filter}`}><ArrowLeft size={15} /> Newer</Link> : <span />}
            {(pageNumber + 1) * pageSize < total && <Link className="btn secondary small" href={`/dashboard/activity?page=${pageNumber + 1}${filter}`}>Older <ArrowRight size={15} /></Link>}
          </nav>
        )}
      </Card>
    </div>
  );
}
