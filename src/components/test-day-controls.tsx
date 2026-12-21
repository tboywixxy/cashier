"use client";

import { useEffect, useState } from "react";

function setTestCookie(name: string, value: string, remove = false) {
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; SameSite=Lax${remove ? "; Max-Age=0" : ""}`;
}

export function TestDayControls({ today, date, shift }: { today: string; date: string | null; shift: "morning" | "night" }) {
  const [chosenDate, setChosenDate] = useState(date ?? today);
  const [chosenShift, setChosenShift] = useState(shift);
  const [busy, setBusy] = useState<"morning" | "night" | "apply" | "reset" | null>(null);

  useEffect(() => {
    const clear = () => setBusy(null);
    window.addEventListener("pageshow", clear);
    return () => window.removeEventListener("pageshow", clear);
  }, []);

  function apply(nextDate: string, nextShift: "morning" | "night", source: "morning" | "night" | "apply") {
    if (busy !== null) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate) || Number.isNaN(Date.parse(`${nextDate}T12:00:00Z`))) return;
    setBusy(source);
    setTestCookie("cashier_test_date", nextDate);
    setTestCookie("cashier_test_shift", nextShift);
    const url = new URL(window.location.href);
    url.searchParams.delete("date");
    url.searchParams.delete("shift");
    url.searchParams.delete("assignment");
    window.location.assign(url.pathname + url.search + url.hash);
  }

  function reset() {
    if (busy !== null) return;
    setBusy("reset");
    setTestCookie("cashier_test_date", "", true);
    setTestCookie("cashier_test_shift", "", true);
    const url = new URL(window.location.href);
    url.searchParams.delete("date");
    url.searchParams.delete("shift");
    url.searchParams.delete("assignment");
    window.location.assign(url.pathname + url.search + url.hash);
  }

  return <div className="test-day-controls" aria-label="Testing business day">
    <span className="test-day-label">Test day</span>
    <input aria-label="Test business date" type="date" value={chosenDate} onChange={(event) => setChosenDate(event.target.value)} />
    <div className="test-shift-buttons" role="group" aria-label="Test shift">
      {(["morning", "night"] as const).map((period) => <button key={period} type="button" className={chosenShift === period ? "selected" : ""} aria-pressed={chosenShift === period} disabled={busy !== null} aria-busy={busy === period} onClick={() => { setChosenShift(period); apply(chosenDate, period, period); }}>{busy === period && <span className="button-spinner" aria-hidden="true" />}{period === "morning" ? "Morning" : "Night"}</button>)}
    </div>
    <button type="button" className="test-day-apply" disabled={busy !== null} aria-busy={busy === "apply"} onClick={() => apply(chosenDate, chosenShift, "apply")}>{busy === "apply" && <span className="button-spinner" aria-hidden="true" />}Use date</button>
    {date && <button type="button" className="test-day-reset" disabled={busy !== null} aria-busy={busy === "reset"} onClick={reset}>{busy === "reset" && <span className="button-spinner" aria-hidden="true" />}Today</button>}
  </div>;
}
