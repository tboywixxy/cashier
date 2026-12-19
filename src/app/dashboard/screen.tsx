import { signOut } from "@/app/auth-actions";
import Link from "next/link";
import Image from "next/image";
import { notFound } from "next/navigation";
import {
  ArrowLeftRight,
  History,
  LayoutDashboard,
  LogOut,
  Settings2,
  UserRound,
  UsersRound,
} from "lucide-react";
import {
  AdminView,
  CashierView,
  ConfirmerView,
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
import { CashierHistoryView } from "./cashier-history-view";
import { ProfileView } from "./profile-view";
import { RefreshOnReturn } from "@/components/refresh-on-return";
import { DashboardRefresh } from "@/components/dashboard-refresh";
import { businessToday } from "@/lib/format";
import { cookies } from "next/headers";
import { TestDayControls } from "@/components/test-day-controls";

export type AdminSection =
  "overview" | "cashiers" | "operations" | "team" | "settings" | "activity" | "profile" | "history";

async function DashboardPanels({
  supabase,
  actor,
  section,
  date,
  cashierId,
  search,
  page,
  tab,
  companyName,
  company,
  shift,
  testDate,
  testShift,
  record,
  assignment,
  step,
  direction,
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
  testShift?: "morning" | "night";
  record?: string;
  assignment?: string;
  step?: string;
  direction?: string;
}) {
  let content: React.ReactNode = null;
  let failure: string | null = null;
  let platformBody: React.ReactNode = null;
  const platformTab = ["companies", "create", "subscriptions", "history"].includes(tab ?? "") ? tab! : "companies";
  try {
    if (section === "profile") {
      content = await ProfileView({ supabase, actor, companyName });
    } else if (section === "activity") {
      content = await ActivityView({ supabase, actor, page, cashierId });
    } else if (section === "history" && actor.role === "cashier") {
      content = await CashierHistoryView({ supabase, actor, date, record });
    } else if (actor.role === "platform_admin") {
      platformBody = platformTab === "history"
        ? await PlatformEvents({ supabase })
        : await PlatformView({ supabase, tab: platformTab });
    } else if (actor.role === "company_admin") {
      content = await AdminView({ supabase, actor, company, section, date: date ?? testDate, cashierId, search, tab, shift: shift ?? testShift, direction });
    } else if (actor.role === "confirmer") {
      content = await ConfirmerView({ supabase, actor, date: date ?? testDate, tab, testDate, testShift });
    } else {
      content = await CashierView({ supabase, actor, date, tab, testDate, testShift, assignment, step });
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
  return failure ? <DashboardDataError message={failure} /> : content;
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
  const testing = process.env.NODE_ENV === "development";
  const cookieStore = testing ? await cookies() : null;
  const testDateValue = cookieStore?.get("cashier_test_date")?.value;
  const testDate = testDateValue && /^\d{4}-\d{2}-\d{2}$/.test(testDateValue) && !Number.isNaN(Date.parse(`${testDateValue}T12:00:00Z`)) ? testDateValue : undefined;
  const testShiftValue = cookieStore?.get("cashier_test_shift")?.value;
  const testShift = testShiftValue === "morning" || testShiftValue === "night" ? testShiftValue : undefined;
  const title =
    section === "profile" ? "Your profile" : actor.role === "platform_admin"
      ? section === "activity" ? "Platform activity" : "Platform overview"
      : actor.role === "company_admin"
        ? {
            overview: "Company overview",
            cashiers: "Cashiers",
            operations: "Shifts and transfers",
            team: "Team and access",
            settings: "Settings and exports",
            activity: "Activity history",
            profile: "Your profile",
            history: "Shift history",
          }[section]
        : actor.role === "confirmer"
          ? section === "activity" ? "Activity history" : "Confirmer workspace"
          : section === "activity" ? "Activity history" : section === "history" ? "Shift history" : "My shift";
  return (
    <DashboardShell
      brand={<Link className="company-brand" href="/dashboard" aria-label="E-Dollar Group dashboard">
        <Image className="brand-full" src="/brand/e-dollar-full.png" alt="" width={360} height={120} priority />
        <Image className="brand-symbol" src="/brand/e-dollar-mark.png" alt="" width={56} height={56} priority />
      </Link>}
      navigation={<>
          <Link
            className={`sidebar-link${section === "overview" ? " active" : ""}`}
            href="/dashboard"
          >
            <LayoutDashboard size={19} /><span className="sidebar-link-label">{actor.role === "cashier" ? "My shift" : "Overview"}</span>
          </Link>
          {actor.role === "cashier" && <Link className={`sidebar-link${section === "history" ? " active" : ""}`} href="/dashboard/history"><History size={19} /><span className="sidebar-link-label">History</span></Link>}
          {actor.role === "company_admin" && (
            <>
              <Link
                className={`sidebar-link${section === "cashiers" ? " active" : ""}`}
                href="/dashboard/cashiers"
              >
                <UsersRound size={19} /><span className="sidebar-link-label">Cashiers</span>
              </Link>
              <Link
                className={`sidebar-link${section === "operations" ? " active" : ""}`}
                href="/dashboard/operations"
              >
                <ArrowLeftRight size={19} /><span className="sidebar-link-label">Shifts and transfers</span>
              </Link>
              <Link
                className={`sidebar-link${section === "team" ? " active" : ""}`}
                href="/dashboard/team"
              >
                <UsersRound size={19} /><span className="sidebar-link-label">Team</span>
              </Link>
              <Link
                className={`sidebar-link${section === "settings" ? " active" : ""}`}
                href="/dashboard/settings"
              >
                <Settings2 size={19} /><span className="sidebar-link-label">Settings</span>
              </Link>
            </>
          )}
          <Link
            className={`sidebar-link${section === "activity" ? " active" : ""}`}
            href="/dashboard/activity"
          >
            <History size={19} /><span className="sidebar-link-label">Activity</span>
          </Link>
          <Link
            className={`sidebar-link${section === "profile" ? " active" : ""}`}
            href="/dashboard/profile"
          >
            <UserRound size={19} /><span className="sidebar-link-label">Profile</span>
          </Link>
        </>}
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
        <div className="dashboard-intro">
          <div className="dashboard-intro-left">
            <h2>{title}</h2>

          </div>
          <div className="dashboard-header-actions">
          {testing && <details className="cashier-test-controls"><summary>Test day</summary><TestDayControls today={company ? businessToday(company.timezone) : businessToday("UTC")} date={testDate ?? null} shift={testShift ?? "morning"} /></details>}
          <DashboardRefresh />
          <form action={signOut}>
            <button className="dashboard-signout" type="submit" aria-label="Sign out">
              <LogOut size={16} aria-hidden="true" />
              <small>Sign out</small>
            </button>
          </form>
          </div>
        </div>
        <Notice error={params.error} success={params.success} noticeId={params.notice_id} />
        <RefreshOnReturn route={`/dashboard${section === "overview" ? "" : `/${section}`}?${new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === "string")).toString()}`} />
        <DashboardPanels shift={params.shift} testDate={testDate} testShift={testShift}
            record={params.record}
            assignment={params.assignment}
            step={params.step}
            direction={params.direction}
            supabase={supabase}
            actor={actor}
            section={section}
            date={params.date}
            cashierId={params.cashier}
            search={params.q}
            page={params.page}
            tab={params.tab}
            companyName={companyName}
            company={company}
          />
    </DashboardShell>
  );
}
