"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReportResetContext } from "@/lib/report-clear";
import { CustomSelect } from "@/components/custom-select";
import { AmountInput } from "@/components/amount-input";
import { PasswordInput } from "@/components/password-input";
import { ReportNameField } from "@/components/report-name-field";
import { SubmitButton } from "@/components/submit-button";
import { formatBalanceAmount } from "@/lib/amount-format";
import { REMITTANCE_SLOTS, slotLabel, type RemittanceSlot } from "@/lib/boss-remittances";
import { submitConfirmerTelecelReport } from "./actions";
import styles from "../cashier/cashier.module.css";

type TelecelDraftState = {
  confirmerName: string;
  reportSlot: string;
  amount: string;
};

export type TelecelSlotSummary = {
  staffName: string;
  amount: string;
};

const DRAFT_EVENT = "confirmer-telecel-draft-change";

function subscribeDraft(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(DRAFT_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(DRAFT_EVENT, callback);
  };
}

export function ConfirmerTelecelForm({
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
  submittedNotice?: { confirmer?: string; slot?: string };
  submittedBySlot: Partial<Record<RemittanceSlot, TelecelSlotSummary>>;
}) {
  const storageKey = `confirmer_telecel_draft:${companyId}:${reportDate}:${reset?.id ?? "normal"}`;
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

  const draft = useMemo<TelecelDraftState>(() => {
    const fallback: TelecelDraftState = {
      confirmerName: "",
      reportSlot: reset?.slots[0] ?? "",
      amount: "",
    };
    if ((submitted && !editedSinceSubmit) || !rawStored) return fallback;
    try {
      const parsed = JSON.parse(rawStored) as Partial<TelecelDraftState>;
      const validSlot =
        parsed.reportSlot === "12pm" || parsed.reportSlot === "5pm" || parsed.reportSlot === "5am"
          ? parsed.reportSlot
          : "";
      return {
        confirmerName: typeof parsed.confirmerName === "string" ? parsed.confirmerName : "",
        reportSlot: validSlot,
        amount: typeof parsed.amount === "string" ? parsed.amount : "",
      };
    } catch {
      return fallback;
    }
  }, [rawStored, submitted, editedSinceSubmit, reset]);

  function writeDraft(next: TelecelDraftState) {
    if (submitted && !editedSinceSubmit) setEditedSinceSubmit(true);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
      window.dispatchEvent(new Event(DRAFT_EVENT));
    } catch {}
  }

  const selectedSlotInfo = draft.reportSlot
    ? submittedBySlot[draft.reportSlot as RemittanceSlot]
    : undefined;

  const activeBanner = selectedSlotInfo
    ? `${slotLabel(draft.reportSlot, true)} Telecel report submitted by ${selectedSlotInfo.staffName} (${formatBalanceAmount(selectedSlotInfo.amount, "telecel")}).`
    : submittedNotice
      ? `Telecel report submitted${submittedNotice.confirmer ? ` by ${submittedNotice.confirmer}` : ""}${submittedNotice.slot ? ` · ${slotLabel(submittedNotice.slot, true)}` : ""}.`
      : null;

  return (
    <form
      action={submitConfirmerTelecelReport}
      className={styles.form}
      data-managed-submit
    >
      {activeBanner && (
        <div className={`banner ${selectedSlotInfo ? "error" : "success"}`} role="status">
          {activeBanner}
          {selectedSlotInfo && ` Already submitted for ${reportDate}. Ask your admin to clear this report before submitting again.`}
        </div>
      )}
      <input type="hidden" name="company_id" value={companyId} />
      <input type="hidden" name="business_date" value={reportDate} />
      {reset && <input type="hidden" name="reset_id" value={reset.id} />}

      <section className={styles.card} aria-label="Selected date Telecel remittance schedule">
        <h2 className={styles.cardTitle}>
          <span className={styles.symbol} data-type="telecel" aria-hidden="true">GH₵</span>
          Telecel sent to boss · Selected date
        </h2>
        <div className={styles.slotGrid}>
          {REMITTANCE_SLOTS.map((slot) => {
            const entry = submittedBySlot[slot.value];
            return (
              <div
                key={slot.value}
                className={`${styles.slotTile} ${entry ? styles.slotTileDone : ""}`}
              >
                <div className={styles.slotHeading}>
                  <span>{slot.shortLabel.toUpperCase()}</span>
                  <span>{entry ? "Submitted" : "Pending"}</span>
                </div>
                <div className={styles.slotDetail}>
                  {entry
                    ? `${entry.staffName} · ${formatBalanceAmount(entry.amount, "telecel")}`
                    : slot.period === "morning"
                      ? "Morning shift"
                      : "Night shift"}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className={styles.card} aria-label="Telecel report details">
        <div className={styles.amountGrid}>
          <ReportNameField name="confirmer_name" names={names} value={draft.confirmerName} onValueChange={(value) => writeDraft({ ...draft, confirmerName: value })} />
          <CustomSelect
            key={`telecel-slot:${draft.reportSlot}`}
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
          <label htmlFor="telecel-amount">Telecel sent to boss (GH₵)</label>
          <AmountInput
            id="telecel-amount"
            name="amount"
            min="0"
            required
            placeholder="0"
            value={draft.amount}
            onValueChange={(val) => writeDraft({ ...draft, amount: val })}
          />
        </div>
      </section>

      <section className={styles.submitCard} aria-label="Submit Telecel report">
        <PasswordInput
          id="telecel-passcode"
          name="passcode"
          label="Passcode"
          autoComplete="off"
          inputMode="numeric"
          placeholder="Enter passcode"
        />
        <SubmitButton disabled={!!selectedSlotInfo} pendingLabel="Submitting Telecel report…">{selectedSlotInfo ? "Already submitted" : "Submit Telecel report"}</SubmitButton>
      </section>
    </form>
  );
}
