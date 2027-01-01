import { ReportDatePicker } from "@/components/report-date-picker";
import { isReportDate } from "@/lib/report-date";
import { readReportReset } from "@/lib/report-reset";
import { ReportResetNotice } from "@/components/report-reset-notice";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { businessToday } from "@/lib/format";
import { CashierQuickForm } from "./cashier-quick-form";
import styles from "./cashier.module.css";

export const dynamic = "force-dynamic";

export default async function CashierQuickPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; reset?: string; error?: string; submitted?: string; cashier?: string; device?: string; shift?: string }>;
}) {
  const params = await searchParams;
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
  const reset = await readReportReset(params.reset, "cashier");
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
  const [devicesResult, typesResult, profilesResult, shiftsResult] = await Promise.all([
    admin.from("devices").select("id,name").eq("company_id", company.id).eq("active", true).order("name"),
    admin.from("balance_types").select("id,name").eq("company_id", company.id).eq("active", true).order("name"),
    admin.from("profiles").select("id,full_name,active").eq("company_id", company.id).eq("role", "cashier"),
    admin.from("device_shifts").select("device_id,period,cashier_id,status,staff_daily_money_reports(id),device_shift_reports(id)").eq("company_id", company.id).eq("business_date", selectedDate),
  ]);
  if (devicesResult.error) throw devicesResult.error;
  if (typesResult.error) throw typesResult.error;
  if (profilesResult.error) throw profilesResult.error;
  if (shiftsResult.error) throw shiftsResult.error;

  const devices = (devicesResult.data ?? []) as { id: string; name: string }[];
  const types = (typesResult.data ?? []) as { id: string; name: string }[];
  const profiles = (profilesResult.data ?? []) as { id: string; full_name: string; active: boolean }[];
  const nameById = new Map(profiles.map((p) => [p.id, p.full_name]));
  const names = [...new Set(profiles.filter((p) => p.active).map((p) => p.full_name))].sort((a, b) => a.localeCompare(b));
  const submittedBySlot: Record<string, string> = {};
  for (const row of (shiftsResult.data ?? []) as {
    device_id: string;
    period: string;
    cashier_id: string | null;
    status: string;
    staff_daily_money_reports: { id: string }[];
    device_shift_reports: { id: string } | { id: string }[] | null;
  }[]) {
    const hasDeviceReport = Array.isArray(row.device_shift_reports)
      ? row.device_shift_reports.length > 0
      : !!row.device_shift_reports;
    if (["finished", "closing_review", "closed"].includes(row.status) || row.staff_daily_money_reports.length || hasDeviceReport) {
      submittedBySlot[`${row.device_id}:${row.period}`] = nameById.get(row.cashier_id ?? "") ?? "Cashier";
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
            <h1>Cashier shift report</h1>
            <span className="dashboard-intro-role">Cashier</span>
          </div>
          <div className={styles.meta}>
            <span>{formattedDate}</span>
          </div>
        </section>

        <ReportDatePicker date={selectedDate} today={today} action="/cashier" fixed={!!reset} />
        <ReportResetNotice reset={reset} />
        {params.error && (
          <div className="banner error" role="alert">
            {params.error}
          </div>
        )}

        {(!devices.length || !types.length) ? (
          <div className={styles.card}>
            <p className="muted">
              {!devices.length
                ? "Ask your admin to add at least one active device in Settings → Devices first."
                : "Ask your admin to add active money types in Settings first."}
            </p>
          </div>
        ) : (
          <CashierQuickForm
            key={`${selectedDate}:${reset?.id ?? "normal"}`}
            companyId={company.id}
            reset={reset}
            reportDate={selectedDate}
            devices={devices}
            types={types}
            names={names}
            submitted={params.submitted === "1"}
            submittedNotice={params.submitted === "1" ? { cashier: params.cashier, device: params.device, shift: params.shift } : undefined}
            submittedBySlot={submittedBySlot}
          />
        )}
      </div>
    </main>
  );
}
