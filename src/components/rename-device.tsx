"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil, X } from "lucide-react";
import { renameDevice } from "@/app/dashboard/device-actions";
import { SubmitButton } from "@/components/submit-button";

export function RenameDevice({ device }: { device: { id: string; name: string } }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(device.name);
  return <>
    <button type="button" className="textbtn device-rename-button" aria-label={`Edit name of ${device.name}`} aria-haspopup="dialog" onClick={() => {
      setError(null);
      setName(device.name);
      dialog.current?.showModal();
    }}><Pencil size={16} aria-hidden="true" /> Edit name</button>
    <dialog ref={dialog} className="send-money-modal" aria-labelledby={`${id}-title`}>
      <div className="send-money-modal-body">
        <header><h2 id={`${id}-title`}>Edit device name</h2><button type="button" className="textbtn" aria-label="Close" onClick={() => dialog.current?.close()}><X size={21} aria-hidden="true" /></button></header>
        <form className="simple-transfer-form" data-managed-submit action={async (data) => {
          setError(null);
          try {
            const result = await renameDevice(data);
            if (result.error) { setError(result.error); return; }
            dialog.current?.close();
            router.refresh();
          } catch {
            setError("We couldn’t save the name. Please try again.");
          }
        }}>
          <input type="hidden" name="device_id" value={device.id} />
          <div className="field"><label htmlFor={`${id}-name`}>Device name</label><input id={`${id}-name`} name="name" required maxLength={80} value={name} onChange={event => setName(event.target.value)} autoFocus aria-describedby={error ? `${id}-error` : undefined} /></div>
          {error && <p id={`${id}-error`} role="alert">{error}</p>}
          <div className="device-rename-actions"><button type="button" className="btn secondary" onClick={() => dialog.current?.close()}>Cancel</button><SubmitButton>Save name</SubmitButton></div>
        </form>
      </div>
    </dialog>
  </>;
}
