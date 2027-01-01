import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Card, Empty } from "@/components/ui";
import { ActivityList, type ActivityListItem } from "@/components/activity-list";
import type { Actor } from "@/lib/auth";
import { displayDate, displayTime, localDayUtcRange, shiftDisplayLabel } from "@/lib/format";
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
  "staff.money_reported", "device.shift_opened", "device.shift_finished",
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
  if (period && period !== "daily") extra.push(`${shiftDisplayLabel(period, true)} shift`);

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
    case "transfer.initial_balance_set":
      return { title: `${editor} set an initial balance${recipient ? ` for ${recipient}` : ""}`, subtitle: `${type} · ${amount}`, meta: "", tone: "neutral" as const };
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
    case "staff.money_reported": {
      const opening = formatAmount(value(details, "opening"));
      const received = formatAmount(value(details, "received"));
      const spent = formatAmount(value(details, "spent"));
      const remaining = formatAmount(value(details, "remaining"));
      const hasShiftId = Boolean(value(details, "shift_id"));
      const parts = [
        opening ? `${type} opening: ${opening}` : "",
        received ? `${opening ? "Received" : `${type} received`}: ${received}` : "",
        hasShiftId && spent ? `Spent: ${spent}` : "",
        remaining ? `Closing: ${remaining}` : "",
        date,
        period ? `${shiftDisplayLabel(period, true)} shift` : "",
      ].filter(Boolean);
      return { title: `${editor} submitted a daily money report`, subtitle: parts.join(" · "), meta: "", tone: "good" as const };
    }
    case "device.shift_opened":
      return { title: `${editor} started a shift`, subtitle: [date, period ? `${shiftDisplayLabel(period, true)} shift` : ""].filter(Boolean).join(" · "), meta: "", tone: "neutral" as const };
    case "device.shift_finished":
      return { title: `${editor} finished a shift`, subtitle: [date, period ? `${shiftDisplayLabel(period, true)} shift` : ""].filter(Boolean).join(" · "), meta: "", tone: "good" as const };
    case "admin.report_cleared":
      return { title: `${editor} cleared ${recipient || "a staff member’s"} shift records`, subtitle: [date, period ? `${shiftDisplayLabel(period, true)} shift` : "", "Ready for resubmission"].filter(Boolean).join(" · "), meta: "", tone: "warn" as const };
    case "admin.voda_sent":
      return { title: `${editor} recorded Voda sent${recipient ? ` to ${recipient}` : " to a cashier"}`, subtitle: extra.join(" · "), meta: "", tone: "neutral" as const };
    case "funding.created":
      return { title: `${editor} noted amount sent${recipient ? ` to ${recipient}` : " to a confirmer"}`, subtitle: extra.join(" · "), meta: "", tone: "neutral" as const };
    case "receipt.created":
      return { title: `${editor} recorded funds received`, subtitle: extra.join(" · "), meta: "", tone: "neutral" as const };
    case "allocation.created":
      return { title: `${editor} reported amount sent${recipient ? ` to ${recipient}` : " to a cashier"}`, subtitle: extra.join(" · "), meta: "", tone: "neutral" as const };
    case "allocation.acknowledged":
      return { title: `${editor} responded to a transfer to a cashier`, subtitle: `${value(details, "status").replaceAll("_", " ")}${value(details, "note") ? ` · ${value(details, "note")}` : ""}`, meta: date, tone: "neutral" as const };
    case "staff.initial_password_set":
      return { title: `${editor} set an initial password for ${recipient || "a team member"}`, subtitle: "", meta: "", tone: "neutral" as const };
    case "staff.added":
      return { title: `${editor} added ${recipient || "a team member"}`, subtitle: value(details, "role").replaceAll("_", " "), meta: "", tone: "neutral" as const };
    case "staff.invited":
      return { title: `${editor} invited ${recipient || "a team member"}`, subtitle: value(details, "role").replaceAll("_", " "), meta: "", tone: "neutral" as const };
    case "staff.deletion_requested":
    case "company.deletion_requested":
      return { title: `${editor} started deleting ${value(details, "name") || "an account"}`, subtitle: "Access blocked; sign-in account deletion pending", meta: "", tone: "warn" as const };
    case "staff.deleted":
    case "company.deleted":
      return { title: `${editor} deleted ${value(details, "name") || "an account"}`, subtitle: "Financial history retained", meta: "", tone: "warn" as const };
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
  historyHref,
  date,
  timezone: selectedTimezone,
}: {
  supabase: Client;
  actor: Actor;
  page?: string;
  cashierId?: string;
  historyHref?: string;
  date?: string;
  timezone?: string;
}) {
  const pageNumber = /^\d+$/.test(page ?? "") ? Math.min(Number(page), 10000) : 0;
  const pageSize = 15;
  const filterId = actor.role === "company_admin" && /^[0-9a-f-]{36}$/i.test(cashierId ?? "") ? cashierId : null;
  let query = supabase
    .from("audit_events")
    .select("id,action,actor_id,affected_actor_id,subject_id,details,created_at", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(pageNumber * pageSize, (pageNumber + 1) * pageSize - 1);
  query = actor.company_id ? query.eq("company_id", actor.company_id) : query.is("company_id", null);
  if (date && selectedTimezone) {
    const range = localDayUtcRange(date, selectedTimezone);
    query = query.gte("created_at", range.start).lt("created_at", range.end);
  }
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
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const pageHref = (target: number) => historyHref
    ? `${historyHref}&page=${target}`
    : `/dashboard/activity?page=${target}${filter}`;
  const items: ActivityListItem[] = events.map((event) => ({
    ...event,
    ...description(event, actor, typeNames),
    details: event.details ?? {},
    time: displayTime(event.created_at, timezone),
    actorName: value(event.details ?? {}, "actor_name") || (event.actor_id === actor.id ? "You" : "A team member"),
    affectedName: value(event.details ?? {}, "affected_name"),
  }));

  return (
    <div className={`grid activity-page${historyHref ? "" : " activity-page-standalone"}`}>
      {filterId && <div className="span12 activity-heading"><Link className="btn secondary small" href="/dashboard/activity">Show all activity</Link></div>}
      <Card title={filterId ? "Cashier activity" : "Recent activity"} description={`${total} recorded event${total === 1 ? "" : "s"} · newest first`} className="span12 activity-card">
        <div className="activity-scroll" tabIndex={0} aria-label="Activity log entries">
          {items.length ? <ActivityList items={items} typeNames={Object.fromEntries(typeNames)} />
            : <Empty text={pageNumber ? "No more activity on this page." : "No activity has been recorded yet."} />}
        </div>
        <div className="activity-pagination-bar">
          <nav className="activity-pagination" aria-label="Activity pages">
            {pageNumber > 0 ? <Link className="btn secondary small activity-page-arrow" href={pageHref(pageNumber - 1)} aria-label="Previous page"><ArrowLeft size={17} /></Link>
              : <button className="btn secondary small activity-page-arrow" type="button" disabled aria-label="Previous page"><ArrowLeft size={17} /></button>}
            <span aria-live="polite">{pageNumber + 1} of {pageCount}</span>
            {pageNumber + 1 < pageCount ? <Link className="btn secondary small activity-page-arrow" href={pageHref(pageNumber + 1)} aria-label="Next page"><ArrowRight size={17} /></Link>
              : <button className="btn secondary small activity-page-arrow" type="button" disabled aria-label="Next page"><ArrowRight size={17} /></button>}
          </nav>
        </div>
      </Card>
    </div>
  );
}
