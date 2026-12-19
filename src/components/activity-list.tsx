"use client";

import { useEffect, useRef, useState } from "react";
import { Clock3, X } from "lucide-react";
import { Badge } from "@/components/ui";

type DetailValue = string | number | boolean | null | DetailValue[] | { [key: string]: DetailValue };

export type ActivityListItem = {
  id: string;
  action: string;
  actor_id: string;
  affected_actor_id: string | null;
  subject_id: string | null;
  details: Record<string, unknown>;
  created_at: string;
  title: string;
  subtitle: string;
  meta: string;
  tone: "neutral" | "good" | "warn";
  time: string;
  actorName: string;
  affectedName: string;
};

function label(key: string, typeNames: Record<string, string>) {
  if (typeNames[key]) return typeNames[key];
  return key.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function detail(value: unknown, typeNames: Record<string, string>): React.ReactNode {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) {
    if (!value.length) return "—";
    return <div className="activity-detail-group">{value.map((entry, index) => <div key={index} className="activity-detail-entry">{detail(entry, typeNames)}</div>)}</div>;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, DetailValue>);
    if (!entries.length) return "—";
    return <dl className="activity-detail-nested">{entries.map(([key, entry]) => <div key={key}><dt>{label(key, typeNames)}</dt><dd>{detail(entry, typeNames)}</dd></div>)}</dl>;
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

export function ActivityList({ items, typeNames }: { items: ActivityListItem[]; typeNames: Record<string, string> }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = items.find((item) => item.id === selectedId);
  const closeRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!selectedId) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      triggerRef.current?.focus();
    };
  }, [selectedId]);

  function keepFocusInside(event: React.KeyboardEvent<HTMLElement>) {
    if (event.key !== "Tab" || !drawerRef.current) return;
    const focusable = Array.from(drawerRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]'));
    if (!focusable.length) return;
    if (event.shiftKey && document.activeElement === focusable[0]) {
      event.preventDefault();
      focusable[focusable.length - 1].focus();
    } else if (!event.shiftKey && document.activeElement === focusable[focusable.length - 1]) {
      event.preventDefault();
      focusable[0].focus();
    }
  }

  return <>
    <ol className="activity-list">
      {items.map((item) => <li key={item.id} className="activity-item">
        <button type="button" className="activity-item-trigger" onClick={(event) => { triggerRef.current = event.currentTarget; setSelectedId(item.id); }} aria-label={`View details: ${item.title}`}>
          <span className={`activity-dot ${item.tone}`} aria-hidden="true"><Clock3 size={16} /></span>
          <span className="activity-item-copy"><span className="activity-item-title"><strong>{item.title}</strong><Badge tone={item.tone}>{item.action === "record.corrected" ? "Edit" : "Recorded"}</Badge></span>{item.subtitle && <span className="activity-item-subtitle">{item.subtitle}</span>}{item.meta && <small>{item.meta}</small>}</span>
          <time dateTime={item.created_at}>{item.time}</time>
        </button>
      </li>)}
    </ol>
    {selected && <div className="report-drawer-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedId(null); }}>
      <aside ref={drawerRef} className="report-drawer activity-drawer" role="dialog" aria-modal="true" aria-labelledby="activity-drawer-title" onKeyDown={keepFocusInside}>
        <div className="report-drawer-header">
          <div><span className="eyebrow">Activity details</span><h2 id="activity-drawer-title">{selected.title}</h2><p><time dateTime={selected.created_at}>{selected.time}</time></p></div>
          <button ref={closeRef} type="button" className="report-drawer-close" aria-label="Close activity details" onClick={() => setSelectedId(null)}><X size={20} /></button>
        </div>
        <div className="report-drawer-body">
          {selected.subtitle && <p className="activity-drawer-summary">{selected.subtitle}</p>}
          {selected.meta && <p className="activity-drawer-summary">{selected.meta}</p>}
          <h3>Event</h3>
          <dl className="activity-detail-list">
            <div><dt>Action</dt><dd>{selected.action.replaceAll("_", " ").replaceAll(".", " · ")}</dd></div>
            <div><dt>Recorded by</dt><dd>{selected.actorName}</dd></div>
            <div><dt>Actor ID</dt><dd>{selected.actor_id}</dd></div>
            {selected.affectedName && <div><dt>Team member</dt><dd>{selected.affectedName}</dd></div>}
            {selected.affected_actor_id && <div><dt>Team member ID</dt><dd>{selected.affected_actor_id}</dd></div>}
            {selected.subject_id && <div><dt>Subject ID</dt><dd>{selected.subject_id}</dd></div>}
            <div><dt>Event ID</dt><dd>{selected.id}</dd></div>
          </dl>
          <h3>Recorded details</h3>
          {Object.keys(selected.details).length ? <dl className="activity-detail-list">{Object.entries(selected.details).map(([key, value]) => <div key={key}><dt>{label(key, typeNames)}</dt><dd>{detail(value, typeNames)}</dd></div>)}</dl>
            : <p className="tiny">No additional details were recorded for this event.</p>}
        </div>
      </aside>
    </div>}
  </>;
}
