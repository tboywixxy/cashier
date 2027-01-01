import { ReportDatePicker } from "@/components/report-date-picker";
import { isReportDate } from "@/lib/report-date";
import { readReportReset } from "@/lib/report-reset";
import { ReportResetNotice } from "@/components/report-reset-notice";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { businessToday } from "@/lib/format";
import type { RemittanceSlot } from "@/lib/boss-remittances";
import { CustomerCareMtnForm, type CustomerCareSlotEntry } from "./customer-care-form";
import styles from "../cashier/cashier.module.css";

export const dynamic = "force-dynamic";

export default async function CustomerCareQuickPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; reset?: string; error?: string; submitted?: string; staff?: string; slot?: string; seat?: string }>;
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
  const reset = await readReportReset(params.reset, "customer-care");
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
  const [todayReportsResult, profilesResult] = await Promise.all([
    admin
      .from("boss_remittance_reports_app")
      .select("report_slot,slot_seat,staff_name,amount")
      .eq("company_id", company.id)
      .eq("business_date", selectedDate)
      .eq("reporter_role", "customer_care")
      .eq("channel", "mtn")
      .order("slot_seat", { ascending: true }),
    admin.from("profiles").select("full_name").eq("company_id", company.id).eq("role", "customer_care").eq("active", true),
  ]);
  if (todayReportsResult.error) throw todayReportsResult.error;
  if (profilesResult.error) throw profilesResult.error;
  const names = [...new Set((profilesResult.data ?? []).map((p) => p.full_name))].sort((a, b) => a.localeCompare(b));

  const submittedBySlot: Partial<Record<RemittanceSlot, CustomerCareSlotEntry[]>> = {};
  if (!todayReportsResult.error) {
    for (const row of (todayReportsResult.data ?? []) as {
      report_slot: RemittanceSlot;
      slot_seat: number;
      staff_name: string;
      amount: string;
    }[]) {
      const list = submittedBySlot[row.report_slot] ?? [];
      list.push({
        seat: row.slot_seat === 2 ? 2 : 1,
        staffName: row.staff_name,
        amount: row.amount,
      });
      submittedBySlot[row.report_slot] = list;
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
            <h1>Customer Care MTN report</h1>
            <span className="dashboard-intro-role">Customer Care</span>
          </div>
          <div className={styles.meta}>
            <span>{formattedDate}</span>
            <span>· 2 staff per shift · 12pm, 5pm, 5am</span>
          </div>
        </section>

        <ReportDatePicker date={selectedDate} today={today} action="/customer-care" fixed={!!reset} />
        <ReportResetNotice reset={reset} />
        {params.error && (
          <div className="banner error" role="alert">
            {params.error}
          </div>
        )}

        <CustomerCareMtnForm
          key={`${selectedDate}:${reset?.id ?? "normal"}`}
          companyId={company.id}
          reset={reset}
          reportDate={selectedDate}
          names={names}
          submitted={params.submitted === "1"}
          submittedNotice={
            params.submitted === "1"
              ? { staff: params.staff, slot: params.slot, seat: params.seat }
              : undefined
          }
          submittedBySlot={submittedBySlot}
        />
      </div>
    </main>
  );
}
