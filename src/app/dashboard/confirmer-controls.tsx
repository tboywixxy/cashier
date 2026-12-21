"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { Pencil, Plus, X } from "lucide-react";
import styles from "./confirmer.module.css";

export function EntryDialog({
  action,
  title,
  date,
  children,
}: {
  action: "Add report" | "Edit" | "Report sent";
  title: string;
  date: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const notice = useSearchParams().get("notice_id");
  const primary = action === "Report sent";
  const Icon = action === "Edit" ? Pencil : Plus;
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={primary ? "Report amount sent to cashier" : `${action === "Edit" ? "Edit" : "Add"} ${title}`}
        className={primary ? "btn" : styles.reportAction}
        onClick={() => dialog.current?.showModal()}
      >
        <Icon size={primary ? 18 : 15} aria-hidden="true" />
        {action === "Add report" ? <>Add<span className={styles.extra}>report</span></> : primary ? "Report sent to cashier" : action}
      </button>
      {/* Keep the request ID mounted even when closed. A server
          redirect replaces the dialog and its form for the next entry. */}
      <dialog
        ref={dialog}
        key={notice}
        aria-labelledby={id}
        className={`send-money-modal ${styles.dialog}`}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div className="send-money-modal-body">
          <header>
            <div>
              <h2 id={id}>{title}</h2>
              <span className="tiny">{date}</span>
            </div>
            <button type="button" className="textbtn" aria-label="Close" onClick={() => dialog.current?.close()}>
              <X size={21} aria-hidden="true" />
            </button>
          </header>
          {children}
        </div>
      </dialog>
    </>
  );
}

const views = ["By cashier", "Entries"] as const;

export function TransferViews({
  action,
  panels,
}: {
  action: ReactNode;
  panels: Record<(typeof views)[number], ReactNode>;
}) {
  const [active, setActive] = useState<(typeof views)[number]>("By cashier");
  const id = useId();
  return (
    <section className={styles.panel} aria-label="Reported sent to cashiers">
      <div className={styles.toolbar}>
        <div className={styles.switcher} role="group" aria-label="Show sent reports">
          {views.map((view) => (
            <button
              type="button"
              key={view}
              aria-pressed={active === view}
              aria-controls={id}
              onClick={() => setActive(view)}
            >
              {view}
            </button>
          ))}
        </div>
        {action}
      </div>
      <div id={id} role="region" aria-label={active}>
        {panels[active]}
      </div>
    </section>
  );
}
