"use client";

import { inviteStaff } from "@/app/actions";
import { PasswordInput } from "@/components/password-input";
import { Field, Select } from "@/components/ui";
import { useFormStatus } from "react-dom";
import { useState } from "react";

function InviteButtons() {
  const { pending } = useFormStatus();
  return <div className="field invite-submit invite-actions">
    <button className="btn" type="submit" disabled={pending} aria-busy={pending} data-submit-button="true">{pending && <span className="button-spinner" aria-hidden="true" />}{pending ? "Adding member…" : "Add member"}</button>
    {/* Create test link button is intentionally commented out. */}
  </div>;
}

export function InviteStaffForm({ devices }: { devices: { id: string; name: string; active: boolean }[] }) {
  const [role, setRole] = useState("company_admin");
  return <div className="stack">
    <form action={inviteStaff} className="invite-form" data-managed-submit>
      <Field label="Full name" name="full_name" required />
      <Field label="Email" name="email" type="email" required />
      <div onChange={event => { if (event.target instanceof HTMLSelectElement) setRole(event.target.value); }}><Select label="Role" name="role" options={[
        { value: "company_admin", label: "Admin" },
        { value: "confirmer", label: "Confirmer" },
        { value: "cashier", label: "Cashier" },
      ]} /></div>
      <div className="field"><PasswordInput id="staff-password" name="password" label="Password (optional)" minLength={12} maxLength={200} autoComplete="new-password" required={false} /></div>
      <InviteButtons />
      <p className="tiny invite-password-help">Use at least 12 characters. If left blank, set their initial password later under Members before they can sign in.</p>
      {role === "cashier" && <fieldset className="invite-shifts"><legend>Assign device shifts</legend><p className="tiny">Choose Morning, Night, or both for each device. You can change these later under Members.</p>{devices.filter(device => device.active).length ? <div className="tablewrap"><table className="table"><thead><tr><th>Device</th><th>Morning</th><th>Night</th></tr></thead><tbody>{devices.filter(device => device.active).map(device => <tr key={device.id}><th scope="row">{device.name}</th>{(["morning", "night"] as const).map(period => <td key={period}><label className="team-shift-choice"><input type="checkbox" name="slot" value={`${device.id}:${period}`} />Assign</label></td>)}</tr>)}</tbody></table></div> : <p>Add a device under Settings → Devices to assign shifts.</p>}</fieldset>}
      {role === "confirmer" && <fieldset className="invite-shifts"><legend>Assign shifts</legend><p className="tiny">Choose Morning, Night, or both.</p><div className="confirmer-shift-choices"><label className="team-shift-choice"><input type="checkbox" name="confirmer_period" value="morning" defaultChecked />Morning (8am–5pm)</label><label className="team-shift-choice"><input type="checkbox" name="confirmer_period" value="night" defaultChecked />Night (5pm–8am)</label></div></fieldset>}
    </form>
  </div>;
}
