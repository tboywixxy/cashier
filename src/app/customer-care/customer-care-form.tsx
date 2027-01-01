"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReportResetContext } from "@/lib/report-clear";
import { reportNameKey } from "@/lib/report-date";
import { CustomSelect } from "@/components/custom-select";
import { AmountInput } from "@/components/amount-input";
import { PasswordInput } from "@/components/password-input";
import { ReportNameField } from "@/components/report-name-field";
import { SubmitButton } from "@/components/submit-button";
import { formatBalanceAmount } from "@/lib/amount-format";
import { REMITTANCE_SLOTS, slotLabel, type RemittanceSlot } from "@/lib/boss-remittances";
import { submitCustomerCareMtnReport } from "./actions";
import styles from "../cashier/cashier.module.css";

type CustomerCareDraftState = {
  staffName: string;
  reportSlot: string;
  amount: string;
};

export type CustomerCareSlotEntry = {
  seat: 1 | 2;
  staffName: string;
  amount: string;
};

const DRAFT_EVENT = "customer-care-mtn-draft-change";

function subscribeDraft(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(DRAFT_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(DRAFT_EVENT, callback);
  };
}

export function CustomerCareMtnForm({
  companyId,
  reset,
  reportDate,
  names,
  submitted,
  submittedNotice,
  submittedBySlot,
}: {
  companyId: string;
  reset?: ReportResetContext;
  reportDate: string;
  names: string[];
  submitted: boolean;
  submittedNotice?: { staff?: string; slot?: string; seat?: string };
  submittedBySlot: Partial<Record<RemittanceSlot, CustomerCareSlotEntry[]>>;
}) {
  const storageKey = `customer_care_mtn_draft:${companyId}:${reportDate}:${reset?.id ?? "normal"}`;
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

  const draft = useMemo<CustomerCareDraftState>(() => {
    const fallback: CustomerCareDraftState = {
      staffName: "",
      reportSlot: reset?.slots[0] ?? "",
      amount: "",
    };
    if ((submitted && !editedSinceSubmit) || !rawStored) return fallback;
    try {
      const parsed = JSON.parse(rawStored) as Partial<CustomerCareDraftState>;
      const validSlot =
        parsed.reportSlot === "12pm" || parsed.reportSlot === "5pm" || parsed.reportSlot === "5am"
          ? parsed.reportSlot
          : "";
      return {
        staffName: typeof parsed.staffName === "string" ? parsed.staffName : "",
        reportSlot: validSlot,
        amount: typeof parsed.amount === "string" ? parsed.amount : "",
      };
    } catch {
      return fallback;
    }
  }, [rawStored, submitted, editedSinceSubmit, reset]);

  function writeDraft(next: CustomerCareDraftState) {
    if (submitted && !editedSinceSubmit) setEditedSinceSubmit(true);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
      window.dispatchEvent(new Event(DRAFT_EVENT));
    } catch {}
  }

  const selectedEntries = draft.reportSlot
    ? (submittedBySlot[draft.reportSlot as RemittanceSlot] ?? [])
    : [];

  const alreadySubmitted = selectedEntries.some(entry => reportNameKey(entry.staffName) === reportNameKey(draft.staffName));
  const blocked = alreadySubmitted || selectedEntries.length >= 2;

  const activeBanner = submittedNotice
    ? `MTN report submitted${submittedNotice.staff ? ` by ${submittedNotice.staff}` : ""}${submittedNotice.seat ? ` (Person ${submittedNotice.seat})` : ""}${submittedNotice.slot ? ` · ${slotLabel(submittedNotice.slot, true)}` : ""}.`
    : draft.reportSlot && selectedEntries.length > 0
      ? `${slotLabel(draft.reportSlot, true)}: ${selectedEntries.length} of 2 Customer Care reports submitted (${selectedEntries.map((item) => `${item.staffName} · ${formatBalanceAmount(item.amount, "mtn")}`).join(", ")}).`
      : null;

  return (
    <form
      action={submitCustomerCareMtnReport}
      className={styles.form}
      data-managed-submit
    >
      {(activeBanner || blocked) && (
        <div className={`banner ${blocked ? "error" : "success"}`} role="status">
          {activeBanner}
          {blocked && ` ${alreadySubmitted ? "You already submitted" : "Both staff slots are already submitted"} for ${reportDate} at ${slotLabel(draft.reportSlot, true)}. Ask your admin to clear the report before submitting again.`}
        </div>
      )}
      <input type="hidden" name="company_id" value={companyId} />
      <input type="hidden" name="business_date" value={reportDate} />
      {reset && <input type="hidden" name="reset_id" value={reset.id} />}

      <section className={styles.card} aria-label="Selected date Customer Care MTN schedule">
        <h2 className={styles.cardTitle}>
          <span className={styles.symbol} data-type="mtn" aria-hidden="true">GH₵</span>
          MTN sent to boss · 2 staff per shift
        </h2>
        <div className={styles.slotGrid}>
          {REMITTANCE_SLOTS.map((slot) => {
            const entries = submittedBySlot[slot.value] ?? [];
            const tileClass =
              entries.length >= 2
                ? `${styles.slotTile} ${styles.slotTileDone}`
                : entries.length === 1
                  ? `${styles.slotTile} ${styles.slotTilePartial}`
                  : styles.slotTile;
            return (
              <div key={slot.value} className={tileClass}>
                <div className={styles.slotHeading}>
                  <span>{slot.shortLabel.toUpperCase()}</span>
                  <span>{entries.length}/2 submitted</span>
                </div>
                <div className={styles.slotDetail}>
                  {entries.length === 0
                    ? slot.period === "morning"
                      ? "Morning shift · 2 slots open"
                      : "Night shift · 2 slots open"
                    : entries
                        .map((item) => `P${item.seat}: ${item.staffName} (${formatBalanceAmount(item.amount, "mtn")})`)
                        .join(" · ")}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className={styles.card} aria-label="Customer Care report details">
        <div className={styles.amountGrid}>
          <ReportNameField name="staff_name" names={names} value={draft.staffName} onValueChange={(value) => writeDraft({ ...draft, staffName: value })} />
          <CustomSelect
            key={`cc-slot:${draft.reportSlot}`}
            label="Report time"
            name="report_slot"
            defaultValue={draft.reportSlot}
            options={REMITTANCE_SLOTS.filter(slot => !reset || reset.slots.includes(slot.value)).map((slot) => ({
              value: slot.value,
              label: slot.label,
            }))}
            onValueChange={(value) => writeDraft({ ...draft, reportSlot: value })}
          />
        </div>

        <div className={styles.amountField}>
          <label htmlFor="cc-mtn-amount">MTN sent to boss (GH₵)</label>
          <AmountInput
            id="cc-mtn-amount"
            name="amount"
            min="0"
            required
            placeholder="0"
            value={draft.amount}
            onValueChange={(val) => writeDraft({ ...draft, amount: val })}
          />
        </div>
      </section>

      <section className={styles.submitCard} aria-label="Submit MTN report">
        <PasswordInput
          id="cc-passcode"
          name="passcode"
          label="Passcode"
          autoComplete="off"
          inputMode="numeric"
          placeholder="Enter passcode"
        />
        <SubmitButton disabled={blocked} pendingLabel="Submitting MTN report…">{blocked ? "Already submitted" : "Submit MTN report"}</SubmitButton>
      </section>
    </form>
  );
}
