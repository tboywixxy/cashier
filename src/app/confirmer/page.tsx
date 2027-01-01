import { ReportDatePicker } from "@/components/report-date-picker";
import { VodaSetupNotice } from "@/components/voda-setup-notice";
import { isMissingVodaRouting } from "@/lib/voda-routing";
import { reportNameKey, isReportDate } from "@/lib/report-date";
import { readReportReset } from "@/lib/report-reset";
import { ReportResetNotice } from "@/components/report-reset-notice";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { businessToday } from "@/lib/format";
import type { RemittanceSlot } from "@/lib/boss-remittances";
import { ConfirmerQuickForm } from "./confirmer-quick-form";
import { ConfirmerTelecelForm, type TelecelSlotSummary } from "./confirmer-telecel-form";
import styles from "../cashier/cashier.module.css";

export const dynamic = "force-dynamic";

export default async function ConfirmerQuickPage({
  searchParams,
}: {
  searchParams: Promise<{
    date?: string;
    reset?: string;
    error?: string;
    submitted?: string;
    telecel_submitted?: string;
    confirmer?: string;
    shift?: string;
    slot?: string;
    tab?: string;
  }>;
}) {
  const params = await searchParams;
  const activeTab = params.tab === "telecel" ? "telecel" : "shift";
  const admin = createAdminClient();
  const [companiesResult, activeAdminsResult] = await Promise.all([
    admin.from("companies").select("id,name,timezone,created_at").order("created_at", { ascending: false }),
    admin.from("profiles").select("company_id").eq("role", "company_admin").eq("active", true),
  ]);
  if (companiesResult.error) throw companiesResult.error;
  if (activeAdminsResult.error) throw activeAdminsResult.error;

  const activeCompanyIds = new Set(
    (activeAdminsResult.data ?? []).map((row) => row.company_id).filter((id): id is string => !!id),
  );
  const allCompanies = (companiesResult.data ?? []) as { id: string; name: string; timezone: string }[];
  const reset = await readReportReset(params.reset, activeTab === "telecel" ? "telecel" : "confirmer");
  const company = reset
    ? allCompanies.find(item => item.id === reset.companyId)
    : allCompanies.find((item) => activeCompanyIds.has(item.id)) ?? allCompanies[0];

  if (!company) {
    return (
      <main className={styles.page}>
        <div className={styles.shell}>
          <div className="banner error">No active company is configured yet.</div>
        </div>
      </main>
    );
  }

  const today = businessToday(company.timezone);
  const selectedDate = reset?.day ?? (isReportDate(params.date) && params.date <= today ? params.date : today);
  const [devicesResult, typesResult, profilesResult, todayReportsResult, telecelReportsResult] = await Promise.all([
    admin.from("devices").select("id,name").eq("company_id", company.id).eq("active", true).order("name"),
    admin.from("balance_types").select("id,name").eq("company_id", company.id).eq("active", true).eq("confirmer_enabled", true).order("name"),
    admin.from("profiles").select("id,full_name,active").eq("company_id", company.id).eq("role", "confirmer"),
    admin.from("staff_daily_money_reports").select("actor_id,period").eq("company_id", company.id).eq("business_date", selectedDate).is("shift_id", null).order("created_at", { ascending: false }),
    admin
      .from("boss_remittance_reports_app")
      .select("report_slot,staff_name,amount")
      .eq("company_id", company.id)
      .eq("business_date", selectedDate)
      .eq("reporter_role", "confirmer")
      .eq("channel", "telecel"),
  ]);
  if (devicesResult.error) throw devicesResult.error;
  const routingUnavailable = isMissingVodaRouting(typesResult.error);
  if (typesResult.error && !routingUnavailable) throw typesResult.error;
  if (profilesResult.error) throw profilesResult.error;
  if (todayReportsResult.error) throw todayReportsResult.error;
  if (telecelReportsResult.error) throw telecelReportsResult.error;

  const devices = (devicesResult.data ?? []) as { id: string; name: string }[];
  const types = (typesResult.data ?? []) as { id: string; name: string }[];
  const profiles = (profilesResult.data ?? []) as { id: string; full_name: string; active: boolean }[];
  const nameById = new Map(profiles.map((p) => [p.id, p.full_name]));
  const names = [...new Set(profiles.filter((p) => p.active).map((p) => p.full_name))].sort((a, b) => a.localeCompare(b));
  const submittedByPeriod: Record<string, string> = {};
  for (const row of (todayReportsResult.data ?? []) as { actor_id: string; period: string }[]) {
    const name = nameById.get(row.actor_id);
    if (name) submittedByPeriod[`${reportNameKey(name)}:${row.period}`] = name;
  }
  const telecelSubmittedBySlot: Partial<Record<RemittanceSlot, TelecelSlotSummary>> = {};
  if (!telecelReportsResult.error) {
    for (const row of (telecelReportsResult.data ?? []) as { report_slot: RemittanceSlot; staff_name: string; amount: string }[]) {
      telecelSubmittedBySlot[row.report_slot] = {
        staffName: row.staff_name,
        amount: row.amount,
      };
    }
  }
  const formattedDate = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${selectedDate}T12:00:00Z`));

  return (
    <main className={styles.page}>
      <div className={styles.shell}>
        <div className={styles.topbar}>
          <Link href="/" className={styles.brand} aria-label="EDOLLAR Group home">
            <Image src="/brand/e-dollar-mark.png" alt="" width={40} height={44} priority />
            <span>EDOLLAR<small>Group</small></span>
          </Link>
          <Link href="/" className={styles.backLink}>
            <ArrowLeft size={16} aria-hidden="true" /> Change role
          </Link>
        </div>

        <section className={styles.headerCard}>
          <div className={styles.headerRow}>
            <h1>{activeTab === "telecel" ? "Confirmer Telecel report" : "Confirmer shift report"}</h1>
            <span className="dashboard-intro-role">Confirmer</span>
          </div>
          <div className={styles.meta}>
            <span>{formattedDate}</span>
            {activeTab === "telecel" && <span>· Telecel sent to boss (12pm, 5pm, 5am)</span>}
          </div>
        </section>

        <nav className={styles.modeTabs} aria-label="Confirmer report sections">
          <Link
            href={`/confirmer?date=${selectedDate}`}
            className={`${styles.modeTab} ${activeTab === "shift" ? styles.modeTabActive : ""}`}
            aria-current={activeTab === "shift" ? "page" : undefined}
          >
            Shift report
          </Link>
          <Link
            href={`/confirmer?tab=telecel&date=${selectedDate}`}
            className={`${styles.modeTab} ${activeTab === "telecel" ? styles.modeTabActive : ""}`}
            aria-current={activeTab === "telecel" ? "page" : undefined}
          >
            Telecel to boss (12pm · 5pm · 5am)
          </Link>
        </nav>

        <ReportDatePicker date={selectedDate} today={today} action="/confirmer" tab={activeTab} fixed={!!reset} />
        <ReportResetNotice reset={reset} />
        {params.error && (
          <div className="banner error" role="alert">
            {params.error}
          </div>
        )}

        {activeTab === "telecel" ? (
          <ConfirmerTelecelForm
            key={`${selectedDate}:${reset?.id ?? "normal"}`}
            companyId={company.id}
            reset={reset}
            reportDate={selectedDate}
            names={names}
            submitted={params.telecel_submitted === "1"}
            submittedNotice={
              params.telecel_submitted === "1"
                ? { confirmer: params.confirmer, slot: params.slot }
                : undefined
            }
            submittedBySlot={telecelSubmittedBySlot}
          />
        ) : routingUnavailable ? (
          <VodaSetupNotice />
        ) : !types.length ? (
          <div className={styles.card}>
            <p className="muted">Ask your admin to add active money types in Settings first.</p>
          </div>
        ) : (
          <ConfirmerQuickForm
            key={`${selectedDate}:${reset?.id ?? "normal"}`}
            companyId={company.id}
            reset={reset}
            reportDate={selectedDate}
            devices={devices}
            types={types}
            names={names}
            submitted={params.submitted === "1"}
            submittedNotice={params.submitted === "1" ? { confirmer: params.confirmer, shift: params.shift } : undefined}
            submittedByPeriod={submittedByPeriod}
          />
        )}
      </div>
    </main>
  );
}
