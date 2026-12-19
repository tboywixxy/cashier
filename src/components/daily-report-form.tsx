"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { submitReport } from "@/app/actions";
import { SubmitButton } from "@/components/submit-button";
import { displayDate } from "@/lib/format";
import Link from "next/link";
import { AmountInput } from "@/components/amount-input";
import { formatAmount } from "@/lib/amount-format";

type BalanceType = { id: string; name: string };
type SavedReport = {
  id: string;
  period: "morning" | "night" | "daily";
  notes: string;
  submitted_at: string;
  lines: { balance_type_id: string; amount: string; corrected: boolean }[];
};

export function DailyReportForm({
  today,
  initialPeriod,
  types,
  allTypes,
  submittedToday,
}: {
  today: string;
  initialPeriod?: "morning" | "night";
  types: BalanceType[];
  allTypes: BalanceType[];
  submittedToday: string[];
}) {
  const [businessDate, setBusinessDate] = useState(today);
  const [period, setPeriod] = useState<"morning" | "night" | null>(initialPeriod ?? null);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [checkedDate, setCheckedDate] = useState("");
  const [reports, setReports] = useState<SavedReport[]>([]);
  const [limits, setLimits] = useState<Record<string, string>>({});
  const [checking, setChecking] = useState(true);
  const [checkError, setCheckError] = useState("");
  const [retryKey, setRetryKey] = useState(0);
  const [submission, submitAction, isPending] = useActionState(submitReport, { error: null });
  const submitting = useRef(false);
  const completed = types.filter((type) => amounts[type.id]?.trim()).length;
  const missingNames = types.filter((type) => !amounts[type.id]?.trim()).map((type) => type.name);
  const submittedPeriods = checkedDate === businessDate
    ? reports.map((report) => report.period)
    : businessDate === today ? submittedToday : [];
  const alreadySubmitted = period !== null && submittedPeriods.includes(period);

  useEffect(() => {
    if (!isPending) submitting.current = false;
  }, [isPending]);

  useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) return;
    const controller = new AbortController();
    fetch(`/api/cashier/reports?date=${encodeURIComponent(businessDate)}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not check reports for this date.");
        return body as { reports: SavedReport[]; limits: { balance_type_id: string; allocated: string }[] };
      })
      .then((body) => {
        setReports(body.reports);
        setLimits(Object.fromEntries(body.limits.map((limit) => [limit.balance_type_id, limit.allocated])));
        setCheckedDate(businessDate);
        setCheckError("");
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setCheckError(error.message || "Could not check reports for this date.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, [businessDate, retryKey]);

  function changeDate(value: string) {
    setBusinessDate(value);
    setPeriod(null);
    setCheckedDate("");
    setReports([]);
    setLimits({});
    setCheckError("");
    setChecking(/^\d{4}-\d{2}-\d{2}$/.test(value));
  }

  return (
    <form action={submitAction} className="guided-form report-form" data-managed-submit onSubmit={(event) => {
      if (submitting.current) event.preventDefault();
      else submitting.current = true;
    }}>
      <input type="hidden" name="return_to" value="/dashboard?tab=reports" />
      <div className="form-step">
        <span className="step-number">1</span>
        <div>
          <h3>Choose the day and shift</h3>
          <p>Each day has one morning report and one night report.</p>
        </div>
      </div>
      <div className="field report-date">
        <label htmlFor="report-business-date">Business date</label>
        <input id="report-business-date" name="business_date" type="date" required value={businessDate} onChange={(event) => changeDate(event.target.value)} />
      </div>
      <div className="choice-grid">
        {(["morning", "night"] as const).map((option) => {
          const submitted = submittedPeriods.includes(option);
          return (
            <label key={option} className={`choice-card${period === option ? " selected" : ""}${submitted ? " submitted" : ""}`}>
              <input type="radio" name="period" value={option} required disabled={checking || !!checkError || submitted} checked={period === option} onChange={() => setPeriod(option)} />
              <span><strong>{option === "morning" ? "Morning" : "Night"}</strong><small>{checking ? "Checking this date…" : submitted ? "Submitted — see below" : `Record your ${option} balances`}</small></span>
            </label>
          );
        })}
      </div>
      <div className="report-existing" aria-live="polite" aria-busy={checking}>
        {checking ? (
          <div className="stack"><div className="skeleton" style={{ height: 18, width: 180 }} /><div className="skeleton" style={{ height: 58 }} /></div>
        ) : checkError ? (
          <div className="stack"><p className="form-warning" role="alert">{checkError}</p><button type="button" className="btn secondary small" onClick={() => { setChecking(true); setCheckError(""); setRetryKey((value) => value + 1); }}>Try again</button></div>
        ) : reports.length ? (
          <>
            <strong>Already submitted for {displayDate(businessDate)}</strong>
            <div className="report-existing-grid">
              {reports.map((report) => (
                <div className="report-existing-card" key={report.id}>
                  <div className="report-existing-head"><strong>{report.period === "daily" ? "Daily (previous format)" : report.period === "morning" ? "Morning" : "Night"}</strong><span>Submitted</span></div>
                  {report.lines.map((line) => (
                    <div className="report-existing-line" key={line.balance_type_id}>
                      <span>{allTypes.find((type) => type.id === line.balance_type_id)?.name ?? "Balance"}{line.corrected ? " · corrected" : ""}</span>
                      <strong>{formatAmount(line.amount)}</strong>
                    </div>
                  ))}
                  {report.notes && <p className="tiny">{report.notes}</p>}
                </div>
              ))}
            </div>
            <Link className="open-link" href={`/dashboard?tab=reports&date=${businessDate}`}>Open saved reports</Link>
          </>
        ) : (
          businessDate ? <p>No reports submitted for {displayDate(businessDate)} yet.</p> : <p>Choose a date to check its reports.</p>
        )}
      </div>
      <div className="form-step">
        <span className="step-number">2</span>
        <div>
          <h3>Enter each balance</h3>
          <p>Use 0 when there is no amount for a balance type.</p>
        </div>
      </div>
      <div className="report-progress" aria-live="polite">{completed} of {types.length} balances entered</div>
      <div className="balance-input-grid">
        {types.map((type) => (
          <div className="balance-input" key={type.id}>
            <input type="hidden" name="type_id" value={type.id} />
            <label htmlFor={`amount-${type.id}`}>{type.name}</label>
            <small className="tiny">Allocated through this date: {checkedDate === businessDate ? formatAmount(limits[type.id] ?? "0") : "Checking..."}</small>
            <div className="amount-input-wrap"><span aria-hidden="true">Amount</span><AmountInput id={`amount-${type.id}`} name="line_amount" min="0" max={checkedDate === businessDate ? limits[type.id] ?? "0" : undefined} placeholder="0.00" required value={amounts[type.id] ?? ""} onValueChange={(entered) => setAmounts((previous) => ({ ...previous, [type.id]: entered }))} /></div>
          </div>
        ))}
      </div>
      <div className="field">
        <label htmlFor="report_notes">Notes <span className="optional-label">optional</span></label>
        <textarea id="report_notes" name="notes" placeholder="Add context your admin should know about this shift." />
      </div>
      {alreadySubmitted && <p className="form-warning" role="status">This shift was already submitted for {displayDate(businessDate)}. Choose the other shift or another day.</p>}
      {submission.error && <p className="form-warning" role="alert">{submission.error}</p>}
      {!period && !checking && !checkError && <p className="form-warning" role="status">Choose Morning or Night before submitting.</p>}
      {period && missingNames.length > 0 && !checking && !checkError && !alreadySubmitted && <p className="form-warning" role="status">Enter {missingNames.join(", ")} before submitting. Enter 0 if a balance is empty.</p>}
      <div className="form-footer">
        <p>After submission, changes are recorded as corrections so the history stays clear.</p>
        <SubmitButton pendingLabel="Submitting report…" disabled={!types.length || !period || checking || !!checkError || alreadySubmitted || completed !== types.length}>Submit report</SubmitButton>
      </div>
    </form>
  );
}
