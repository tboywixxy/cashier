"use client";

import { useEffect, useState } from "react";
import { submitReport } from "@/app/actions";
import { SubmitButton } from "@/components/submit-button";
import { displayDate } from "@/lib/format";
import Link from "next/link";

type BalanceType = { id: string; name: string };
type SavedReport = {
  id: string;
  period: "morning" | "night";
  notes: string;
  submitted_at: string;
  lines: { balance_type_id: string; amount: string; corrected: boolean }[];
};

export function DailyReportForm({
  today,
  types,
  allTypes,
  submittedToday,
}: {
  today: string;
  types: BalanceType[];
  allTypes: BalanceType[];
  submittedToday: string[];
}) {
  const [businessDate, setBusinessDate] = useState(today);
  const [period, setPeriod] = useState<"morning" | "night" | null>(null);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [checkedDate, setCheckedDate] = useState("");
  const [reports, setReports] = useState<SavedReport[]>([]);
  const [checking, setChecking] = useState(true);
  const [checkError, setCheckError] = useState("");
  const [retryKey, setRetryKey] = useState(0);
  const completed = types.filter((type) => amounts[type.id]?.trim()).length;
  const submittedPeriods = checkedDate === businessDate
    ? reports.map((report) => report.period)
    : businessDate === today ? submittedToday : [];
  const alreadySubmitted = period !== null && submittedPeriods.includes(period);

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
        return body as { reports: SavedReport[] };
      })
      .then((body) => {
        setReports(body.reports);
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
    setCheckError("");
    setChecking(/^\d{4}-\d{2}-\d{2}$/.test(value));
  }

  return (
    <form action={submitReport} className="guided-form report-form">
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
                  <div className="report-existing-head"><strong>{report.period === "morning" ? "Morning" : "Night"}</strong><span>Submitted</span></div>
                  {report.lines.map((line) => (
                    <div className="report-existing-line" key={line.balance_type_id}>
                      <span>{allTypes.find((type) => type.id === line.balance_type_id)?.name ?? "Balance"}{line.corrected ? " · corrected" : ""}</span>
                      <strong>{line.amount}</strong>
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
            <div className="amount-input-wrap"><span aria-hidden="true">Amount</span><input id={`amount-${type.id}`} name="line_amount" inputMode="decimal" placeholder="0.00" required value={amounts[type.id] ?? ""} onChange={(event) => setAmounts((previous) => ({ ...previous, [type.id]: event.target.value }))} /></div>
          </div>
        ))}
      </div>
      <div className="field">
        <label htmlFor="report_notes">Notes <span className="optional-label">optional</span></label>
        <textarea id="report_notes" name="notes" placeholder="Add context your admin should know about this shift." />
      </div>
      {alreadySubmitted && <p className="form-warning" role="status">This shift was already submitted for {displayDate(businessDate)}. Choose the other shift or another day.</p>}
      <div className="form-footer">
        <p>After submission, changes are recorded as corrections so the history stays clear.</p>
        <SubmitButton pendingLabel="Submitting report…" disabled={!types.length || !period || checking || !!checkError || alreadySubmitted || completed !== types.length}>Submit report</SubmitButton>
      </div>
    </form>
  );
}
