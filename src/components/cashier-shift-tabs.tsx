"use client";

import { useState, type ReactNode } from "react";

export type ShiftTab = "opening" | "money" | "closing";

const tabs: { key: ShiftTab; label: string }[] = [
  { key: "opening", label: "Opening balance" },
  { key: "money", label: "Money received" },
  { key: "closing", label: "Closing balance" },
];

export function ShiftTabNav({ active, onChange }: { active: ShiftTab; onChange: (tab: ShiftTab) => void }) {
  return <div className="shift-tab-list" role="group" aria-label="Shift sections">
    {tabs.map(({ key, label }) => <button key={key} type="button" className={`shift-tab ${active === key ? "active" : ""}`} aria-pressed={active === key} onClick={() => onChange(key)}>{label}</button>)}
  </div>;
}

export function CashierShiftTabs({ opening, money, closing, initialTab = "opening" }: { opening: ReactNode; money: ReactNode; closing: ReactNode; initialTab?: ShiftTab }) {
  const [active, setActive] = useState<ShiftTab>(initialTab);
  return <div className="shift-tabs">
    <ShiftTabNav active={active} onChange={setActive} />
    <section className="shift-tab-panel" aria-label={`${tabs.find((tab) => tab.key === active)?.label} section`}>
      {active === "opening" ? opening : active === "money" ? money : closing}
    </section>
  </div>;
}
