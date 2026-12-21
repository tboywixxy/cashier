"use client";

import { assignDeviceShift } from "@/app/actions";
import { SubmitButton } from "@/components/submit-button";
import { Select } from "@/components/ui";

type Device = { id: string; name: string };
type Staff = { id: string; full_name: string };
export function DeviceShiftAssignment({ devices, staff, returnTo }: {
  devices: Device[];
  staff: Staff[];
  returnTo: string;
}) {
  return <form action={assignDeviceShift} className="operation-form-grid">
    <input type="hidden" name="return_to" value={returnTo} />
    <Select label="Device" name="device_id" options={devices.map((device) => ({ value: device.id, label: device.name }))} />
    <Select label="Shift" name="period" options={[{ value: "morning", label: "Morning (8am–5pm)" }, { value: "night", label: "Night (5pm–8am)" }]} />
    <Select label="Cashier" name="cashier_id" options={staff.map((person) => ({ value: person.id, label: person.full_name }))} />
    <SubmitButton pendingLabel="Saving…" disabled={!devices.length || !staff.length}>Save assignment</SubmitButton>
    <p className="tiny shift-assignment-note">This assignment applies to future shifts until you change it. Existing shift records keep their cashier.</p>
  </form>;
}
