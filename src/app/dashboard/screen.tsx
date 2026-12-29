import { signOut } from "@/app/auth-actions";
import { Suspense } from "react";
import Link from "next/link";
import Image from "next/image";
import { notFound, redirect } from "next/navigation";
import {
  Headset,
  History,
  Monitor,
  LayoutDashboard,
  Settings2,
  Smartphone,
  UserRound,
} from "lucide-react";
import {
  AdminView,
  PlatformEvents,
  PlatformView,
  type Company,
} from "./views";
import { Notice } from "@/components/ui";
import { DashboardShell } from "@/components/dashboard-shell";
import { DashboardTabs } from "@/components/dashboard-tabs";
import { requireActor } from "@/lib/auth";
import { errorMessage } from "@/lib/validation";
import { DashboardDataError } from "@/components/dashboard-data-error";
import { ActivityView } from "./activity-view";
import { ProfileView } from "./profile-view";
import { RefreshOnReturn } from "@/components/refresh-on-return";
import { DashboardRefresh } from "@/components/dashboard-refresh";
import { SignOutButton } from "@/components/submit-button";
import { DashboardLoading } from "@/components/dashboard-loading";
import { businessToday } from "@/lib/format";
import { cookies } from "next/headers";
import { RoleDatePicker } from "@/components/role-date-picker";
import { SimpleShiftsView } from "./simple-shifts-view";
import { SimpleCashierView } from "./simple-cashier-view";
import { SimpleConfirmerView } from "./simple-confirmer-view";
import { SimpleAdminView } from "./simple-admin-view";
import { BossRemittancesView } from "./boss-remittances-panel";
import { DetectCompanyTimezone } from "@/components/detect-company-timezone";

export type AdminSection =
  "overview" | "cashiers" | "reconciliation" | "shifts" | "operations" | "team" | "settings" | "activity" | "profile" | "history" | "telecel" | "customer-care";

async function DashboardPanels({
  supabase,
  actor,
  section,
  date,
  cashierId,
  search,
  page,
  tab,
  shift,
  companyName,
  company,
  testDate,
  record,
  assignment,
  direction,
  device,
  transferSaved,
}: Awaited<ReturnType<typeof requireActor>> & {
  section: AdminSection;
  date?: string;
  cashierId?: string;
  search?: string;
  page?: string;
  tab?: string;
  companyName: string;
  company: Company | null;
  shift?: string;
  testDate?: string;
  record?: string;
  assignment?: string;
  direction?: string;
  device?: string;
  transferSaved?: boolean;
}) {
  let content: React.ReactNode = null;
  let failure: string | null = null;
  let platformBody: React.ReactNode = null;
  const platformTab = ["companies", "create", "subscriptions", "history"].includes(tab ?? "") ? tab! : "companies";
  try {
    if (section === "profile") {
      content = await ProfileView({ supabase, actor, companyName });
    } else if (section === "activity") {
      content = await ActivityView({ supabase, actor, page, cashierId, date: actor.role === "cashier" || actor.role === "confirmer" ? date : undefined, timezone: company?.timezone });
    } else if (section === "history" && actor.role === "cashier" && company) {
      content = await SimpleCashierView({ supabase, actor, company, date: date ?? testDate, shiftId: record });
    } else if (actor.role === "platform_admin") {
      platformBody = platformTab === "history"
        ? await PlatformEvents({ supabase })
        : await PlatformView({ supabase, tab: platformTab });
    } else if (section === "shifts" && actor.role === "company_admin" && company) {
      content = await SimpleShiftsView({ supabase, actor });
    } else if ((section === "telecel" || section === "customer-care") && actor.role === "company_admin" && company) {
      content = await BossRemittancesView({ supabase, actor, company, mode: section, date: date ?? testDate, tab });
    } else if (actor.role === "company_admin" && company && (section === "overview" || section === "operations" || section === "cashiers")) {
      content = await SimpleAdminView({ supabase, actor, company, section, date: date ?? testDate, shift, deviceId: device });
    } else if (actor.role === "company_admin") {
      content = await AdminView({ supabase, actor, company, section, date: date ?? testDate, cashierId, search, page, tab, direction });
    } else if (actor.role === "confirmer" && company) {
      content = await SimpleConfirmerView({ supabase, actor, company, date: date ?? testDate, shift, deviceId: device });
    } else if (actor.role === "cashier" && company) {
      content = await SimpleCashierView({ supabase, actor, company, date: date ?? testDate, assignmentId: assignment, shiftId: record, deviceId: device, period: shift });
    }
  } catch (error) {
    console.error("Dashboard records could not load", error);
    failure = errorMessage(error, "We couldn’t load this section. Check your connection and try again.");
  }
  if (!failure && actor.role === "platform_admin" && section === "overview") {
    content = <div className="grid">
      <DashboardTabs label="Platform sections" active={platformTab} items={[
        { key: "companies", label: "Companies", href: "/dashboard?tab=companies" },
        { key: "create", label: "Create company", href: "/dashboard?tab=create" },
        { key: "subscriptions", label: "Subscriptions", href: "/dashboard?tab=subscriptions" },
        { key: "history", label: "History", href: "/dashboard?tab=history" },
      ]} />
      <div className="span12">{platformBody}</div>
    </div>;
  }
  if (!failure && actor.role === "company_admin" && ["settings", "shifts", "team"].includes(section)) {
    content = <div className="grid simple-workspace">
      <DashboardTabs label="Settings sections" active={section} items={[
        { key: "settings", label: "General", href: "/dashboard/settings" },
        { key: "shifts", label: "Devices", href: "/dashboard/shifts" },
        { key: "team", label: "Team", href: "/dashboard/team" },
      ]} />
      <div className="span12">{content}</div>
    </div>;
  }
  return failure ? <DashboardDataError message={failure} transferSaved={transferSaved} /> : content;
}

export default async function DashboardScreen({
  searchParams,
  section,
}: {
  section: AdminSection;
  searchParams: Promise<{
    error?: string;
    success?: string;
    notice_id?: string;
    allocation_saved?: string;
    date?: string;
    cashier?: string;
    q?: string;
    page?: string;
    tab?: string;
    shift?: string;
    record?: string;
    assignment?: string;
    step?: string;
    direction?: string;
    device?: string;
  }>;
}) {
  const { supabase, actor } = await requireActor();
  if (section === "history" ? actor.role !== "cashier" : section !== "overview" && section !== "activity" && section !== "profile" && actor.role !== "company_admin") notFound();
  let companyName = "Cashier Records";
  let company: Company | null = null;
  if (actor.company_id) {
    const companyResult = await supabase.from("companies").select("*").eq("id", actor.company_id).single();
    if (companyResult.data) {
      company = companyResult.data as Company;
      companyName = company.name;
    }
  }
  const params = await searchParams;
  if (section === "shifts" && params.device) redirect("/dashboard/shifts");
  const companyDevicesResult = (actor.role === "confirmer" || actor.role === "company_admin" || actor.role === "cashier") && actor.company_id
    ? await supabase.from("devices").select("id,name").eq("company_id", actor.company_id).eq("active", true).order("name")
    : null;
  if (companyDevicesResult?.error) throw companyDevicesResult.error;
  const sidebarDevices = (companyDevicesResult?.data ?? []) as { id: string; name: string }[];
  const selectedDevice = section === "overview" && params.device
    ? sidebarDevices.find((item) => item.id === params.device) : undefined;
  if (section === "overview" && params.device && !selectedDevice && actor.role !== "platform_admin") notFound();
  if (actor.role === "cashier" && section === "activity") redirect("/dashboard");
  if (actor.role === "company_admin" && (section === "operations" || section === "activity" || section === "cashiers" || section === "reconciliation")) redirect("/dashboard");
  if (section === "operations" && params.tab === "shifts") {
    const query = new URLSearchParams();
    if (params.date) query.set("date", params.date);
    if (params.shift) query.set("shift", params.shift);
    redirect(`/dashboard/shifts${query.size ? `?${query}` : ""}`);
  }
  const cookieDate = (actor.role === "confirmer" || actor.role === "cashier")
    ? (await cookies()).get(`cashier_view_date_${actor.role}`)?.value : undefined;
  const roleDate = (actor.role === "confirmer" || actor.role === "cashier") && company
    ? cookieDate && /^\d{4}-\d{2}-\d{2}$/.test(cookieDate) && Number.isFinite(Date.parse(`${cookieDate}T12:00:00Z`)) && new Date(`${cookieDate}T12:00:00Z`).toISOString().slice(0, 10) === cookieDate ? cookieDate : businessToday(company.timezone)
    : null;
  const operationsDate = section === "operations" && company && params.date
    ? (/^\d{4}-\d{2}-\d{2}$/.test(params.date ?? "") ? params.date! : businessToday(company.timezone))
    : null;
  const adminDate = actor.role === "company_admin" && company
    ? (/^\d{4}-\d{2}-\d{2}$/.test(params.date ?? "") ? params.date! : businessToday(company.timezone))
    : null;
  const headerDate = operationsDate ?? roleDate ?? adminDate;
  const roleBadgeLabel = actor.role === "company_admin"
    ? "Admin"
    : actor.role === "confirmer"
      ? "Confirmer"
      : actor.role === "cashier"
        ? "Cashier"
        : "Platform Admin";
  const title =
    section === "profile" ? "Your profile" : actor.role === "platform_admin"
      ? section === "activity" ? "Platform activity" : "Platform overview"
      : actor.role === "company_admin"
        ? {
            overview: selectedDevice?.name ?? "Confirmer report",
            cashiers: "Daily reports",
            reconciliation: "Reconciliation",
            operations: "Recent records",
            shifts: "Devices",
            team: "Team and access",
            settings: "Settings",
            activity: "Activity history",
            profile: "Your profile",
            history: "Shift history",
            telecel: "Telecel report",
            "customer-care": "Customer Care MTN",
          }[section]
        : actor.role === "confirmer"
          ? section === "activity" ? "Activity history" : selectedDevice?.name ?? "To boss"
          : section === "history" ? "Shift history" : selectedDevice?.name ?? "My shift";
  return (
    <DashboardShell
      header={<>
          <div className="dashboard-intro-left">
            <h2>{title}</h2>
            <div className="dashboard-intro-meta">
              {headerDate && <span className="dashboard-intro-date">{new Intl.DateTimeFormat("en-US", {
                weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
              }).format(new Date(`${headerDate}T12:00:00Z`))}</span>}
              <span className="dashboard-intro-role">{roleBadgeLabel}</span>
            </div>
          </div>
          <div className="dashboard-header-actions">
          {roleDate && (actor.role === "confirmer" || actor.role === "cashier") && <RoleDatePicker key={`${actor.role}:${roleDate}`} date={roleDate} role={actor.role} />}
          <DashboardRefresh />
          <form action={signOut} data-managed-submit>
            <SignOutButton />
          </form>
          </div>
      </>}
      brand={<Link className="company-brand" href="/dashboard" aria-label="EDOLLAR Group dashboard">
        <span className="brand-full" aria-hidden="true">EDOLLAR<small>Group</small></span>
        <Image className="brand-symbol" src="/brand/e-dollar-mark.png" alt="" width={56} height={56} priority />
      </Link>}
      navigation={(() => {
        const preserved = new URLSearchParams();
        if (actor.role === "company_admin") {
          if (params.shift === "morning" || params.shift === "night") preserved.set("shift", params.shift);
          if (params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date)) preserved.set("date", params.date);
        }
        const overviewHref = preserved.size ? `/dashboard?${preserved.toString()}` : "/dashboard";
        const deviceHref = (deviceId: string) => {
          const query = new URLSearchParams(preserved);
          query.set("device", deviceId);
          return `/dashboard?${query.toString()}`;
        };
        return <>
          <Link
            className={`sidebar-link${(section === "overview" && (actor.role === "cashier" || !selectedDevice)) || (actor.role === "company_admin" && section === "cashiers") ? " active" : ""}`}
            href={overviewHref}
          >
            <LayoutDashboard size={19} /><span className="sidebar-link-label">{actor.role === "cashier" ? "My shift" : actor.role === "company_admin" ? "Confirmer report" : actor.role === "confirmer" ? "To boss" : "Overview"}</span>
          </Link>
          {(actor.role === "confirmer" || actor.role === "company_admin") && sidebarDevices.map((item) => <Link
            key={item.id}
            className={`sidebar-link${selectedDevice?.id === item.id ? " active" : ""}`}
            href={deviceHref(item.id)}
          ><Monitor size={19} /><span className="sidebar-link-label">{item.name}</span></Link>)}
          {actor.role === "cashier" && <Link className={`sidebar-link${section === "history" ? " active" : ""}`} href="/dashboard/history"><History size={19} /><span className="sidebar-link-label">History</span></Link>}
          {actor.role === "company_admin" && (
            <>
              <Link
                className={`sidebar-link${section === "telecel" ? " active" : ""}`}
                href={params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? `/dashboard/telecel?date=${params.date}` : "/dashboard/telecel"}
              >
                <Smartphone size={19} /><span className="sidebar-link-label">Telecel report</span>
              </Link>
              <Link
                className={`sidebar-link${section === "customer-care" ? " active" : ""}`}
                href={params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? `/dashboard/customer-care?date=${params.date}` : "/dashboard/customer-care"}
              >
                <Headset size={19} /><span className="sidebar-link-label">Customer Care MTN</span>
              </Link>
              <Link
                className={`sidebar-link${["settings", "shifts", "team"].includes(section) ? " active" : ""}`}
                href="/dashboard/settings"
              >
                <Settings2 size={19} /><span className="sidebar-link-label">Settings</span>
              </Link>
            </>
          )}
          <details className="sidebar-more" open={section === "activity" || section === "profile"}><summary>More</summary>{actor.role !== "company_admin" && actor.role !== "cashier" && <Link
            className={`sidebar-link${section === "activity" ? " active" : ""}`}
            href="/dashboard/activity"
          >
            <History size={19} /><span className="sidebar-link-label">Activity</span>
          </Link>}
          <Link
            className={`sidebar-link${section === "profile" ? " active" : ""}`}
            href="/dashboard/profile"
          >
            <UserRound size={19} /><span className="sidebar-link-label">Profile</span>
          </Link></details>
        </>;
      })()}
      footer={<Link className="sidebar-footer profile-shortcut" href="/dashboard/profile" aria-label="View your profile">
          <span className="avatar">
            {actor.full_name.trim().charAt(0).toUpperCase()}
          </span>
          <span className="sidebar-person">
            <strong>{actor.full_name}</strong>
            <small>{actor.role.replaceAll("_", " ")}</small>
          </span>
        </Link>}
    >
        {actor.role === "company_admin" && company?.timezone_detected_at === null && <DetectCompanyTimezone companyId={company.id} />}
        <Notice error={params.error} success={params.success} noticeId={params.notice_id} />
        <RefreshOnReturn route={`/dashboard${section === "overview" ? "" : `/${section}`}?${new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === "string")).toString()}`} />
        <Suspense fallback={<DashboardLoading />}>
        <DashboardPanels shift={params.shift} testDate={roleDate ?? undefined} transferSaved={Boolean(params.success && /^[0-9a-f-]{36}$/i.test(params.allocation_saved ?? ""))}
            record={params.record}
            assignment={params.assignment}
            direction={params.direction}
            device={params.device}
            supabase={supabase}
            actor={actor}
            section={section}
            date={roleDate ?? params.date}
            cashierId={params.cashier}
            search={params.q}
            page={params.page}
            tab={params.tab}
            companyName={companyName}
            company={company}
          />
        </Suspense>
    </DashboardShell>
  );
}
