"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

export function SendMoneyModal({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <><button type="button" className="btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>Note sent to confirmer</button>{open && createPortal(<MoneyDialog onClose={() => setOpen(false)}>{children}</MoneyDialog>, document.body)}</>;
}

function MoneyDialog({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="send-money-modal" aria-labelledby={title} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="send-money-modal-body">
      <header><h2 id={title}>Note amount sent to confirmer</h2><button type="button" className="textbtn" aria-label="Close" onClick={onClose}><X size={22} /></button></header>
      {children}
    </div>
  </dialog>;
}
