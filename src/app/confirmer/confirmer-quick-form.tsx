"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReportResetContext } from "@/lib/report-clear";
import { reportNameKey } from "@/lib/report-date";
import { CustomSelect } from "@/components/custom-select";
import { AmountInput } from "@/components/amount-input";
import { PasswordInput } from "@/components/password-input";
import { ReportNameField } from "@/components/report-name-field";
import { SubmitButton } from "@/components/submit-button";
import { balanceCurrencySymbol, formatBalanceAmount } from "@/lib/amount-format";
import { shiftDisplayLabel } from "@/lib/format";
import { decimal } from "@/lib/admin-reconciliation";
import { cents } from "@/lib/money.mjs";
import { submitConfirmerQuickReport } from "./actions";
import styles from "../cashier/cashier.module.css";

type DraftState = {
  confirmerName: string;
  period: string;
  amounts: Record<string, string>;
};

const DRAFT_EVENT = "confirmer-quick-draft-change";

function subscribeDraft(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(DRAFT_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(DRAFT_EVENT, callback);
  };
}

export function ConfirmerQuickForm({
  companyId,
  reset,
  reportDate,
  devices,
  types,
  names,
  submitted,
  submittedNotice,
  submittedByPeriod,
}: {
  companyId: string;
  reset?: ReportResetContext;
  reportDate: string;
  devices: { id: string; name: string }[];
  types: { id: string; name: string }[];
  names: string[];
  submitted: boolean;
  submittedNotice?: { confirmer?: string; shift?: string };
  submittedByPeriod: Record<string, string>;
}) {
  const storageKey = `confirmer_quick_draft:${companyId}:${reportDate}:${reset?.id ?? "normal"}`;
  const [editedSinceSubmit, setEditedSinceSubmit] = useState(false);

  useEffect(() => {
    if (!submitted) return;
    try {
      window.localStorage.removeItem(storageKey);
      window.dispatchEvent(new Event(DRAFT_EVENT));
    } catch {}
  }, [storageKey, submitted]);

  const rawStored = useSyncExternalStore(
    subscribeDraft,
    () => {
      try {
        return window.localStorage.getItem(storageKey) ?? "";
      } catch {
        return "";
      }
    },
    () => "",
  );

  const draft = useMemo<DraftState>(() => {
    const fallback: DraftState = {
      confirmerName: "",
      period: reset?.period ?? "",
      amounts: {},
    };
    if ((submitted && !editedSinceSubmit) || !rawStored) return fallback;
    try {
      const parsed = JSON.parse(rawStored) as Partial<DraftState>;
      const validPeriod = parsed.period === "morning" || parsed.period === "night"
        ? parsed.period
        : "";
      return {
        confirmerName: typeof parsed.confirmerName === "string" ? parsed.confirmerName : "",
        period: validPeriod,
        amounts: parsed.amounts && typeof parsed.amounts === "object" ? parsed.amounts : {},
      };
    } catch {
      return fallback;
    }
  }, [rawStored, submitted, editedSinceSubmit, reset]);

  function writeDraft(next: DraftState) {
    if (submitted && !editedSinceSubmit) setEditedSinceSubmit(true);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
      window.dispatchEvent(new Event(DRAFT_EVENT));
    } catch {}
  }

  function updateAmount(key: string, value: string) {
    writeDraft({
      ...draft,
      amounts: { ...draft.amounts, [key]: value },
    });
  }

  function sentTotalForType(typeId: string, typeName: string) {
    let total = BigInt(0);
    for (const device of devices) {
      const raw = draft.amounts[`sent:${device.id}:${typeId}`];
      if (!raw) continue;
      try {
        total += cents(raw);
      } catch {
        // Ignore partial invalid numeric entry while typing.
      }
    }
    return formatBalanceAmount(decimal(total), typeName);
  }

  const selectedSubmittedBy = draft.period ? submittedByPeriod[`${reportNameKey(draft.confirmerName)}:${draft.period}`] : undefined;
  const blocked = !!selectedSubmittedBy;
  const activeBanner = draft.period
    ? selectedSubmittedBy
      ? `Confirmer report submitted for ${selectedSubmittedBy} · ${shiftDisplayLabel(draft.period, true)}.`
      : null
    : submittedNotice
      ? `Confirmer report submitted${submittedNotice.confirmer ? ` for ${submittedNotice.confirmer}` : ""}${submittedNotice.shift ? ` · ${shiftDisplayLabel(submittedNotice.shift, true)}` : ""}.`
      : null;

  return (
    <form
      action={submitConfirmerQuickReport}
      className={styles.form}
      data-managed-submit
    >
      {activeBanner && (
        <div className={`banner ${blocked ? "error" : "success"}`} role="status">
          {activeBanner}
          {blocked && ` Already submitted for ${reportDate}. Ask your admin to clear this report before submitting again.`}
        </div>
      )}
      <input type="hidden" name="company_id" value={companyId} />
      <input type="hidden" name="business_date" value={reportDate} />
      {reset && <input type="hidden" name="reset_id" value={reset.id} />}

      <section className={styles.card} aria-label="Confirmer details">
        <div className={styles.amountGrid}>
          <ReportNameField name="confirmer_name" names={names} value={draft.confirmerName} onValueChange={(value) => writeDraft({ ...draft, confirmerName: value })} />
          <CustomSelect
            key={`shift:${draft.period}`}
            label="Shift"
            name="period"
            defaultValue={draft.period}
            options={[
              { value: "morning", label: "Morning (8am–5pm)" },
              { value: "night", label: "Night (5pm–8am)" },
            ].filter(item => !reset || item.value === reset.period)}
            onValueChange={(value) => writeDraft({ ...draft, period: value })}
          />
        </div>
      </section>

      {devices.length > 0 && (
        <section className={styles.card} aria-label="Money sent to devices">
          <h2 className={styles.cardTitle}>Money sent to devices</h2>
          {devices.map((device) => (
            <div key={device.id} style={{ display: "grid", gap: 10, paddingTop: 6, borderTop: "1px solid var(--line)" }}>
              <strong style={{ fontSize: ".95rem" }}>{device.name}</strong>
              <div className={`${styles.selectGrid} ${types.length === 2 ? styles.centeredDeviceAmounts : ""}`}>
                {types.map((type) => {
                  const symbol = balanceCurrencySymbol(type.name) || type.name.charAt(0).toUpperCase();
                  const key = `sent:${device.id}:${type.id}`;
                  return (
                    <div key={type.id} className={styles.amountField}>
                      <label htmlFor={key}>{type.name} ({symbol})</label>
                      <AmountInput
                        id={key}
                        name={key}
                        min="0"
                        placeholder="0"
                        value={draft.amounts[key] ?? ""}
                        onValueChange={(val) => updateAmount(key, val)}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </section>
      )}

      {types.map((type) => {
        const symbol = balanceCurrencySymbol(type.name) || type.name.charAt(0).toUpperCase();
        const slug = type.name.trim().toLowerCase();
        return (
          <section key={type.id} className={styles.card} aria-label={`${type.name} report`}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <h2 className={styles.cardTitle}>
                <span className={styles.symbol} data-type={slug} aria-hidden="true">{symbol}</span>
                {type.name}
              </h2>
              <span style={{ fontSize: ".84rem", color: "var(--muted)", fontWeight: 600 }}>
                Sent to cashiers: {sentTotalForType(type.id, type.name)}
              </span>
            </div>
            <div className={styles.selectGrid}>
              <div className={styles.amountField}>
                <label htmlFor={`opening-${type.id}`}>Opening balance ({symbol})</label>
                <AmountInput
                  id={`opening-${type.id}`}
                  name={`opening:${type.id}`}
                  min="0"
                  required
                  placeholder="0"
                  value={draft.amounts[`opening:${type.id}`] ?? ""}
                  onValueChange={(val) => updateAmount(`opening:${type.id}`, val)}
                />
              </div>
              <div className={styles.amountField}>
                <label htmlFor={`received-${type.id}`}>Received from boss ({symbol})</label>
                <AmountInput
                  id={`received-${type.id}`}
                  name={`received:${type.id}`}
                  min="0"
                  required
                  placeholder="0"
                  value={draft.amounts[`received:${type.id}`] ?? ""}
                  onValueChange={(val) => updateAmount(`received:${type.id}`, val)}
                />
              </div>
              <div className={styles.amountField}>
                <label htmlFor={`remaining-${type.id}`}>Closing balance ({symbol})</label>
                <AmountInput
                  id={`remaining-${type.id}`}
                  name={`remaining:${type.id}`}
                  min="0"
                  required
                  placeholder="0"
                  value={draft.amounts[`remaining:${type.id}`] ?? ""}
                  onValueChange={(val) => updateAmount(`remaining:${type.id}`, val)}
                />
              </div>
            </div>
          </section>
        );
      })}

      <section className={styles.submitCard} aria-label="Submit report">
        <PasswordInput
          id="confirmer-passcode"
          name="passcode"
          label="Passcode"
          autoComplete="off"
          inputMode="numeric"
          placeholder="Enter passcode"
        />
        <SubmitButton disabled={blocked} pendingLabel="Submitting report…">{blocked ? "Already submitted" : "Submit report"}</SubmitButton>
      </section>
    </form>
  );
}
