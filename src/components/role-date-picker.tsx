"use client";

import { useState, type FormEvent } from "react";

export function RoleDatePicker({ date, role }: { date: string; role: "cashier" | "confirmer" }) {
  const [chosen, setChosen] = useState(date);

  function view(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(chosen) || !Number.isFinite(Date.parse(`${chosen}T12:00:00Z`)) || new Date(`${chosen}T12:00:00Z`).toISOString().slice(0, 10) !== chosen) return;
    document.cookie = `cashier_view_date_${role}=${encodeURIComponent(chosen)}; Path=/dashboard; Max-Age=2592000; SameSite=Lax`;
    const url = new URL(window.location.href);
    for (const key of ["date", "page", "record", "assignment", "step", "shift"]) url.searchParams.delete(key);
    window.location.assign(url.pathname + url.search);
  }

  return <form className="role-date-picker date-action" onSubmit={view} aria-label="View business date">
    <input aria-label="Business date" type="date" value={chosen} onChange={(event) => setChosen(event.target.value)} required />
    <button className="btn secondary small" type="submit">View</button>
  </form>;
}
