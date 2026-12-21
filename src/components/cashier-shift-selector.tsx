"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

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
      <label className="cashier-selector-field">
        <span>Device used</span>
        <select
          value={selectedDeviceId}
          disabled={loading || !devices.length}
          onChange={(event) => navigate(event.target.value, selectedPeriod)}
        >
          {devices.map((device) => (
            <option key={device.id} value={device.id}>{device.name}</option>
          ))}
        </select>
      </label>
      <label className="cashier-selector-field">
        <span>Shift</span>
        <select
          value={selectedPeriod}
          disabled={loading}
          onChange={(event) => navigate(selectedDeviceId, event.target.value)}
        >
          <option value="morning">Morning (8am–5pm)</option>
          <option value="night">Night (5pm–8am)</option>
        </select>
      </label>
      {loading && <span className="cashier-selector-loading"><span className="button-spinner" aria-hidden="true" /> Loading…</span>}
    </div>
  );
}
