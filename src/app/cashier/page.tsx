import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { businessToday, currentShiftPeriod, shiftDisplayLabel } from "@/lib/format";
import { balanceCurrencySymbol } from "@/lib/amount-format";
import { CustomSelect } from "@/components/custom-select";
import { AmountInput } from "@/components/amount-input";
import { PasswordInput } from "@/components/password-input";
import { SubmitButton } from "@/components/submit-button";
import { submitCashierQuickReport } from "./actions";
import styles from "./cashier.module.css";

export const dynamic = "force-dynamic";

export default async function CashierQuickPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; submitted?: string; cashier?: string; device?: string; shift?: string }>;
}) {
  const params = await searchParams;
  const admin = createAdminClient();
  const { data: companies, error: companyError } = await admin
    .from("companies")
    .select("id,name,timezone")
    .order("created_at", { ascending: true })
    .limit(1);
  if (companyError) throw companyError;
  const company = companies?.[0];

  if (!company) {
    return (
      <main className={styles.page}>
        <div className={styles.shell}>
          <div className="banner error">No active company is configured yet.</div>
        </div>
      </main>
    );
  }

  const [cashiersResult, devicesResult, typesResult] = await Promise.all([
    admin.from("profiles").select("id,full_name").eq("company_id", company.id).eq("role", "cashier").eq("active", true).order("full_name"),
    admin.from("devices").select("id,name").eq("company_id", company.id).eq("active", true).order("name"),
    admin.from("balance_types").select("id,name").eq("company_id", company.id).eq("active", true).order("name"),
  ]);
  if (cashiersResult.error) throw cashiersResult.error;
  if (devicesResult.error) throw devicesResult.error;
  if (typesResult.error) throw typesResult.error;

  const cashiers = (cashiersResult.data ?? []) as { id: string; full_name: string }[];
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

        {(!cashiers.length || !devices.length || !types.length) ? (
          <div className={styles.card}>
            <p className="muted">Ask your admin to add active cashiers, devices, and money types first.</p>
          </div>
        ) : (
          <form action={submitCashierQuickReport} className={styles.form} data-managed-submit>
            <input type="hidden" name="company_id" value={company.id} />

            <section className={styles.card} aria-label="Shift details">
              <div className={styles.selectGrid}>
                <CustomSelect
                  label="Your name"
                  name="cashier_id"
                  options={cashiers.map((person) => ({ value: person.id, label: person.full_name }))}
                />
                <CustomSelect
                  label="Device used"
                  name="device_id"
                  defaultValue={devices[0]?.id}
                  options={devices.map((device) => ({ value: device.id, label: device.name }))}
                />
                <CustomSelect
                  label="Shift"
                  name="period"
                  defaultValue={defaultPeriod}
                  options={[
                    { value: "morning", label: "Morning (8am–5pm)" },
                    { value: "night", label: "Night (5pm–8am)" },
                  ]}
                />
              </div>
            </section>

            {types.map((type) => {
              const symbol = balanceCurrencySymbol(type.name) || type.name.charAt(0).toUpperCase();
              const slug = type.name.trim().toLowerCase();
              return (
                <section key={type.id} className={styles.card} aria-label={`${type.name} amounts`}>
                  <h2 className={styles.cardTitle}>
                    <span className={styles.symbol} data-type={slug} aria-hidden="true">{symbol}</span>
                    {type.name}
                  </h2>
                  <div className={styles.amountGrid}>
                    <div className={styles.amountField}>
                      <label htmlFor={`opening-${type.id}`}>Opening balance ({symbol})</label>
                      <AmountInput id={`opening-${type.id}`} name={`opening:${type.id}`} min="0" required placeholder="0" />
                    </div>
                    <div className={styles.amountField}>
                      <label htmlFor={`received-${type.id}`}>Received from confirmer ({symbol})</label>
                      <AmountInput id={`received-${type.id}`} name={`received:${type.id}`} min="0" required placeholder="0" />
                    </div>
                    <div className={styles.amountField}>
                      <label htmlFor={`spent-${type.id}`}>Money spent ({symbol})</label>
                      <AmountInput id={`spent-${type.id}`} name={`spent:${type.id}`} min="0" required placeholder="0" />
                    </div>
                    <div className={styles.amountField}>
                      <label htmlFor={`remaining-${type.id}`}>Closing balance ({symbol})</label>
                      <AmountInput id={`remaining-${type.id}`} name={`remaining:${type.id}`} min="0" required placeholder="0" />
                    </div>
                  </div>
                </section>
              );
            })}

            <section className={styles.submitCard} aria-label="Submit report">
              <PasswordInput
                id="cashier-passcode"
                name="passcode"
                label="Passcode"
                autoComplete="off"
                inputMode="numeric"
                placeholder="Enter passcode"
              />
              <SubmitButton pendingLabel="Submitting report…">Submit report</SubmitButton>
            </section>
          </form>
        )}
      </div>
    </main>
  );
}
