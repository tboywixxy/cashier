"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { CustomSelect } from "@/components/custom-select";
import { AmountInput } from "@/components/amount-input";
import { PasswordInput } from "@/components/password-input";
import { SubmitButton } from "@/components/submit-button";
import { balanceCurrencySymbol } from "@/lib/amount-format";
import { submitCashierQuickReport } from "./actions";
import styles from "./cashier.module.css";

type DraftState = {
  cashierName: string;
  deviceId: string;
  period: string;
  amounts: Record<string, string>;
};

const DRAFT_EVENT = "cashier-quick-draft-change";

function subscribeDraft(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(DRAFT_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(DRAFT_EVENT, callback);
  };
}

export function CashierQuickForm({
  companyId,
  today,
  devices,
  types,
  defaultPeriod,
  submitted,
}: {
  companyId: string;
  today: string;
  devices: { id: string; name: string }[];
  types: { id: string; name: string }[];
  defaultPeriod: string;
  submitted: boolean;
}) {
  const storageKey = `cashier_quick_draft:${companyId}:${today}`;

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
      cashierName: "",
      deviceId: devices[0]?.id ?? "",
      period: defaultPeriod,
      amounts: {},
    };
    if (submitted || !rawStored) return fallback;
    try {
      const parsed = JSON.parse(rawStored) as Partial<DraftState>;
      const validDevice = devices.some((item) => item.id === parsed.deviceId)
        ? parsed.deviceId!
        : fallback.deviceId;
      const validPeriod = parsed.period === "morning" || parsed.period === "night"
        ? parsed.period
        : fallback.period;
      return {
        cashierName: typeof parsed.cashierName === "string" ? parsed.cashierName : "",
        deviceId: validDevice,
        period: validPeriod,
        amounts: parsed.amounts && typeof parsed.amounts === "object" ? parsed.amounts : {},
      };
    } catch {
      return fallback;
    }
  }, [rawStored, devices, defaultPeriod, submitted]);

  function writeDraft(next: DraftState) {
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

  return (
    <form
      action={submitCashierQuickReport}
      className={styles.form}
      data-managed-submit
    >
      <input type="hidden" name="company_id" value={companyId} />

      <section className={styles.card} aria-label="Shift details">
        <div className={styles.selectGrid}>
          <div className={styles.amountField}>
            <label htmlFor="cashier-name">Your name</label>
            <input
              id="cashier-name"
              name="cashier_name"
              type="text"
              required
              maxLength={120}
              placeholder="Enter your full name"
              value={draft.cashierName}
              onChange={(event) => writeDraft({ ...draft, cashierName: event.target.value })}
            />
          </div>
          <CustomSelect
            key={`device:${draft.deviceId}`}
            label="Device used"
            name="device_id"
            defaultValue={draft.deviceId}
            options={devices.map((device) => ({ value: device.id, label: device.name }))}
            onValueChange={(value) => writeDraft({ ...draft, deviceId: value })}
          />
          <CustomSelect
            key={`shift:${draft.period}`}
            label="Shift"
            name="period"
            defaultValue={draft.period}
            options={[
              { value: "morning", label: "Morning (8am–5pm)" },
              { value: "night", label: "Night (5pm–8am)" },
            ]}
            onValueChange={(value) => writeDraft({ ...draft, period: value })}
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
                <label htmlFor={`received-${type.id}`}>Received from confirmer ({symbol})</label>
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
                <label htmlFor={`spent-${type.id}`}>Money spent ({symbol})</label>
                <AmountInput
                  id={`spent-${type.id}`}
                  name={`spent:${type.id}`}
                  min="0"
                  required
                  placeholder="0"
                  value={draft.amounts[`spent:${type.id}`] ?? ""}
                  onValueChange={(val) => updateAmount(`spent:${type.id}`, val)}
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
  );
}
