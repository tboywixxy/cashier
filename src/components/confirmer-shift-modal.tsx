"use client";

import { useId, useRef } from "react";
import { saveConfirmerShiftAssignments } from "@/app/actions";
import { SubmitButton } from "@/components/submit-button";

export function ConfirmerShiftModal({ confirmer, periods }: { confirmer: { id: string; full_name: string }; periods: string[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const assigned = periods.length ? periods : ["morning", "night"];
  return <>
    <div className="team-shift-cell"><span>{assigned.map(period => period === "morning" ? "Morning" : "Night").join(" & ")}</span><button type="button" className="textbtn team-shift-action" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>Edit shifts</button></div>
    <dialog ref={dialog} className="confirm-dialog team-shift-dialog" aria-labelledby={titleId}>
      <div className="account-deletion-dialog-header"><div><h2 id={titleId}>Assign shifts</h2><p>{confirmer.full_name}</p></div><button type="button" className="report-drawer-close" aria-label="Close shift popup" onClick={() => dialog.current?.close()}>×</button></div>
      <form action={saveConfirmerShiftAssignments} className="stack"><input type="hidden" name="confirmer_id" value={confirmer.id} /><p>Choose Morning, Night, or both.</p><div className="confirmer-shift-choices"><label className="team-shift-choice"><input type="checkbox" name="confirmer_period" value="morning" defaultChecked={assigned.includes("morning")} />Morning (8am–5pm)</label><label className="team-shift-choice"><input type="checkbox" name="confirmer_period" value="night" defaultChecked={assigned.includes("night")} />Night (5pm–8am)</label></div><div className="confirm-dialog-actions"><button type="button" className="btn secondary" onClick={() => dialog.current?.close()}>Cancel</button><SubmitButton pendingLabel="Saving…">Save shifts</SubmitButton></div></form>
    </dialog>
  </>;
}
