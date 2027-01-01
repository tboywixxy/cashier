import { InputError } from "@/lib/validation";

export function isReportDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "0001-01-01") return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function reportDate(value: unknown, today: string): string {
  if (!isReportDate(value) || value > today) {
    throw new InputError("Choose a valid report date, today or earlier.");
  }
  return value;
}

export function reportDateQuery(form: FormData): string {
  const value = form.get("business_date");
  return isReportDate(value) ? `&date=${value}` : "";
}

export function reportNameKey(name: string): string {
  return name.trim().toLowerCase();
}
