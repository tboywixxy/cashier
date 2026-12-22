import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { businessToday, currentShiftPeriod, shiftDisplayLabel } from "@/lib/format";
import { CashierQuickForm } from "./cashier-quick-form";
import styles from "./cashier.module.css";

export const dynamic = "force-dynamic";

export default async function CashierQuickPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; submitted?: string; cashier?: string; device?: string; shift?: string }>;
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
  const company = allCompanies.find((item) => activeCompanyIds.has(item.id)) ?? allCompanies[0];

  if (!company) {
    return (
      <main className={styles.page}>
        <div className={styles.shell}>
          <div className="banner error">No active company is configured yet.</div>
        </div>
      </main>
    );
  }

  const [devicesResult, typesResult] = await Promise.all([
    admin.from("devices").select("id,name").eq("company_id", company.id).eq("active", true).order("name"),
    admin.from("balance_types").select("id,name").eq("company_id", company.id).eq("active", true).order("name"),
  ]);
  if (devicesResult.error) throw devicesResult.error;
  if (typesResult.error) throw typesResult.error;

  const devices = (devicesResult.data ?? []) as { id: string; name: string }[];
  const types = (typesResult.data ?? []) as { id: string; name: string }[];
  const today = businessToday(company.timezone);
  const defaultPeriod = currentShiftPeriod(company.timezone);
  const formattedDate = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${today}T12:00:00Z`));

  return (
    <main className={styles.page}>
      <div className={styles.shell}>
        <div className={styles.topbar}>
          <Link href="/" className={styles.brand} aria-label="E-Dollar Group home">
            <Image src="/brand/e-dollar-mark.png" alt="" width={40} height={44} priority />
            <span>E-Dollar<small>Group</small></span>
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

        {params.error && (
          <div className="banner error" role="alert">
            {params.error}
          </div>
        )}
        {params.submitted === "1" && (
          <div className="banner success" role="status">
            Shift report submitted
            {params.cashier ? ` for ${params.cashier}` : ""}
            {params.device ? ` · ${params.device}` : ""}
            {params.shift ? ` · ${shiftDisplayLabel(params.shift, true)}` : ""}.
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
            companyId={company.id}
            today={today}
            devices={devices}
            types={types}
            defaultPeriod={defaultPeriod}
            submitted={params.submitted === "1"}
          />
        )}
      </div>
    </main>
  );
}
