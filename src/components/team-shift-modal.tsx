"use client";

import { useId, useRef } from "react";
import { saveCashierShiftAssignments } from "@/app/actions";
import { SubmitButton } from "@/components/submit-button";

type Device = { id: string; name: string; active: boolean };
type Assignment = { device_id: string; period: string; cashier_id: string };

export function TeamShiftModal({ cashier, devices, assignments }: {
  cashier: { id: string; full_name: string };
  devices: Device[];
  assignments: Assignment[];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const activeDevices = devices.filter(device => device.active);
  const current = assignments.filter(item => item.cashier_id === cashier.id);
  const summary = current.length
    ? activeDevices.flatMap(device => {
        const periods = current.filter(item => item.device_id === device.id).map(item => item.period === "morning" ? "Morning" : "Night");
        return periods.length ? [`${device.name}: ${periods.join(" & ")}`] : [];
      }).join("; ") || "No active device shifts"
    : "No shifts assigned";

  return <>
    <div className="team-shift-cell"><span>{summary}</span><button type="button" className="textbtn team-shift-action" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>Edit shifts</button></div>
    <dialog ref={dialog} className="confirm-dialog team-shift-dialog" aria-labelledby={titleId}>
      <div className="account-deletion-dialog-header"><div><h2 id={titleId}>Assign shifts</h2><p>{cashier.full_name}</p></div><button type="button" className="report-drawer-close" aria-label="Close shift popup" onClick={() => dialog.current?.close()}>×</button></div>
      <form action={saveCashierShiftAssignments} className="stack">
        <input type="hidden" name="cashier_id" value={cashier.id} />
        <p className="tiny">Choose Morning, Night, or both for each device. Existing shift records keep their cashier.</p>
        {activeDevices.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Device</th><th>Morning (8am–5pm)</th><th>Night (5pm–8am)</th></tr></thead><tbody>{activeDevices.map(device => <tr key={device.id}><th scope="row">{device.name}</th>{(["morning", "night"] as const).map(period => {
          const assigned = assignments.find(item => item.device_id === device.id && item.period === period);
          return <td key={period}><label className="team-shift-choice"><input type="checkbox" name="slot" value={`${device.id}:${period}`} defaultChecked={assigned?.cashier_id === cashier.id} /><span>{assigned?.cashier_id && assigned.cashier_id !== cashier.id ? "Assigned to another cashier" : "Assign"}</span></label></td>;
        })}</tr>)}</tbody></table></div> : <p>No active devices are available.</p>}
        <div className="confirm-dialog-actions"><button type="button" className="btn secondary" onClick={() => dialog.current?.close()}>Cancel</button><SubmitButton pendingLabel="Saving…" disabled={!activeDevices.length}>Save shifts</SubmitButton></div>
      </form>
    </dialog>
  </>;
}
