import type { ShiftPeriod } from "@/lib/format";
import { InputError } from "@/lib/validation";

export type RemittanceSlot = "12pm" | "5pm" | "5am";
export type RemittanceChannel = "telecel" | "mtn";
export type RemittanceRole = "confirmer" | "customer_care";

export type BossRemittanceRow = {
  id: string;
  actor_id: string;
  reporter_role: RemittanceRole;
  channel: RemittanceChannel;
  business_date: string;
  period: ShiftPeriod;
  report_slot: RemittanceSlot;
  slot_seat: 1 | 2;
  staff_name: string;
  amount: string;
  notes: string;
  created_at: string;
  updated_at: string;
};

export const REMITTANCE_SLOTS: readonly {
  value: RemittanceSlot;
  label: string;
  shortLabel: string;
  period: ShiftPeriod;
}[] = [
  { value: "12pm", label: "12:00 PM (Morning shift)", shortLabel: "12pm", period: "morning" },
  { value: "5pm", label: "5:00 PM (Morning shift)", shortLabel: "5pm", period: "morning" },
  { value: "5am", label: "5:00 AM (Night shift)", shortLabel: "5am", period: "night" },
] as const;

export function isRemittanceSlot(value: string): value is RemittanceSlot {
  return value === "12pm" || value === "5pm" || value === "5am";
}

export function slotPeriod(slot: RemittanceSlot): ShiftPeriod {
  return slot === "5am" ? "night" : "morning";
}

export function slotLabel(slot?: string | null, withShift = false): string {
  const found = REMITTANCE_SLOTS.find((item) => item.value === slot);
  if (!found) return "—";
  return withShift ? found.label : found.shortLabel;
}

export type SeatResolution =
  | { mode: "insert"; seat: 1 | 2 }
  | { mode: "update"; rowId: string; seat: 1 | 2 };

/**
 * Resolves whether a confirmer Telecel submission inserts seat 1 or updates their own existing row.
 */
export function resolveConfirmerTelecelSeat(
  existing: { id: string; actor_id: string; staff_name: string; slot_seat: number }[],
  actorId: string,
  slot: RemittanceSlot,
): SeatResolution {
  const own = existing.find((row) => row.actor_id === actorId);
  if (own) {
    return { mode: "update", rowId: own.id, seat: 1 };
  }
  if (existing.length > 0) {
    throw new InputError(
      `The ${slotLabel(slot)} Telecel report has already been submitted by ${existing[0].staff_name}.`,
    );
  }
  return { mode: "insert", seat: 1 };
}

/**
 * Resolves Customer Care seat assignment (always 2 staff per shift/slot).
 * Allows each person to update their own entry, and blocks a 3rd distinct person for the same slot.
 */
export function resolveCustomerCareSeat(
  existing: { id: string; actor_id: string; staff_name: string; slot_seat: number }[],
  actorId: string,
  slot: RemittanceSlot,
): SeatResolution {
  const own = existing.find((row) => row.actor_id === actorId);
  if (own) {
    return { mode: "update", rowId: own.id, seat: own.slot_seat === 2 ? 2 : 1 };
  }
  const takenSeats = new Set(existing.map((row) => row.slot_seat));
  if (!takenSeats.has(1)) return { mode: "insert", seat: 1 };
  if (!takenSeats.has(2)) return { mode: "insert", seat: 2 };
  const names = existing.map((row) => row.staff_name).join(" and ");
  throw new InputError(
    `Both Customer Care MTN reports for ${slotLabel(slot)} have already been submitted (${names}).`,
  );
}
