"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { CustomSelect } from "./custom-select";

export function CashierShiftSelector({
  devices,
  selectedDeviceId,
  selectedPeriod,
}: {
  devices: { id: string; name: string }[];
  selectedDeviceId: string;
  selectedPeriod: string;
}) {
  const router = useRouter();
  const [loading, startTransition] = useTransition();

  function navigate(nextDeviceId: string, nextPeriod: string) {
    startTransition(() => {
      router.push(`/dashboard?device=${encodeURIComponent(nextDeviceId)}&shift=${encodeURIComponent(nextPeriod)}`);
    });
  }

  return (
    <div className="span12 cashier-shift-selector" aria-busy={loading}>
      <div className="cashier-selector-field">
        <CustomSelect
          key={`device:${selectedDeviceId}`}
          label="Device used"
          name="device_id"
          defaultValue={selectedDeviceId}
          required={false}
          options={devices.map((device) => ({ value: device.id, label: device.name }))}
          onValueChange={(nextDeviceId) => navigate(nextDeviceId, selectedPeriod)}
        />
      </div>
      <div className="cashier-selector-field">
        <CustomSelect
          key={`shift:${selectedPeriod}`}
          label="Shift"
          name="period"
          defaultValue={selectedPeriod}
          required={false}
          options={[
            { value: "morning", label: "Morning (8am–5pm)" },
            { value: "night", label: "Night (5pm–8am)" },
          ]}
          onValueChange={(nextPeriod) => navigate(selectedDeviceId, nextPeriod)}
        />
      </div>
      {loading && <span className="cashier-selector-loading"><span className="button-spinner" aria-hidden="true" /> Loading…</span>}
    </div>
  );
}
