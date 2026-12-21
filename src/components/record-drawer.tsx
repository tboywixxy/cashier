"use client";

import { useEffect, useId, useRef, useState, useTransition, type ReactNode, type MouseEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, X } from "lucide-react";

type Details = { title: string; children: ReactNode };

export function RecordDrawer({ title, children, backHref, onDismiss }: Details & {
  backHref?: string;
  onDismiss?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const router = useRouter();
  const [closing, startTransition] = useTransition();

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  function dismiss() {
    if (backHref) startTransition(() => router.replace(backHref, { scroll: false }));
    else onDismiss?.();
  }
  return (
    <dialog ref={ref} className="record-drawer" aria-labelledby={titleId}
      onCancel={event => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        // An activity panel inside a cashier record handles its own Escape.
        if (!ref.current?.querySelector(".report-drawer-overlay")) dismiss();
      }}
      onClick={event => {
        event.stopPropagation();
        if (event.target === event.currentTarget) dismiss();
      }}>
      <div className="record-drawer-content">
        <div className="report-drawer-header">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="report-drawer-close" disabled={closing} aria-busy={closing} aria-label={closing ? "Closing details" : "Close details"} onClick={dismiss}>
            {closing ? <span className="button-spinner" aria-hidden="true" /> : <X size={19} />}
          </button>
        </div>
        <div className="report-drawer-body">{children}</div>
      </div>
    </dialog>
  );
}

export function RecordButton({title, children, label = "View details"}: Details & {label?: string}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="open-link record-trigger" aria-haspopup="dialog" aria-label={label + " — " + title} onClick={() => setOpen(true)}>
      {label} <ArrowRight size={15} aria-hidden="true" />
    </button>
    {open && <RecordDrawer title={title} onDismiss={() => setOpen(false)}>{children}</RecordDrawer>}
  </>;
}

export function RecordRow({children, as: Tag = "tr", className = ""}: {
  children: ReactNode; as?: "tr" | "div"; className?: string;
}) {
  function open(event: MouseEvent<HTMLElement>) {
    const control = (event.target as Element).closest("a,button,input,select,textarea,label,summary,dialog,form");
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
      (control && event.currentTarget.contains(control)) ||
      window.getSelection()?.toString()) return;
    const trigger = event.currentTarget.querySelector<HTMLElement>(".record-trigger");
    trigger?.focus({preventScroll:true});
    trigger?.click();
  }
  return <Tag className={"record-row " + className} onClick={open}>{children}</Tag>;
}
