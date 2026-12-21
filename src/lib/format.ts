export type ShiftPeriod = "morning" | "night";

/** Morning shift: 8:00 AM – 5:00 PM; Night shift: 5:00 PM – 8:00 AM next morning. */
export function currentShiftPeriod(timezone: string, now = new Date()): ShiftPeriod {
  const hourPart = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "2-digit",
    hourCycle: "h23",
  })
    .formatToParts(now)
    .find((item) => item.type === "hour")?.value;
  const hour = Number(hourPart ?? "8");
  return hour >= 8 && hour < 17 ? "morning" : "night";
}

export function shiftDisplayLabel(period?: string | null, withHours = false): string {
  if (period === "morning") return withHours ? "Morning (8am–5pm)" : "Morning";
  if (period === "night") return withHours ? "Night (5pm–8am)" : "Night";
  return "—";
}

export function displayDate(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${value}T12:00:00Z`));
}
export function businessToday(timezone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
/** UTC boundaries for a calendar day in the company's time zone. */
export function localDayUtcRange(date: string, timezone: string) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const midnightUtc = (day: string) => {
    const desired = Date.parse(`${day}T00:00:00Z`);
    let candidate = desired;
    for (let attempt = 0; attempt < 4; attempt++) {
      const parts = formatter.formatToParts(new Date(candidate));
      const part = (type: string) => Number(parts.find((item) => item.type === type)?.value ?? "0");
      const wallTime = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
      const difference = desired - wallTime;
      if (difference === 0) break;
      candidate += difference;
    }
    return new Date(candidate).toISOString();
  };
  const nextDate = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return { start: midnightUtc(date), end: midnightUtc(nextDate) };
}
export function displayTime(value: string, timezone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: timezone,
  }).format(new Date(value));
}
export function transferTimeIssue(sentAt?: string | null, confirmedAt?: string | null) {
  if (!sentAt) return null;
  const sent = Date.parse(sentAt);
  if (!Number.isFinite(sent)) return null;
  if (confirmedAt && sent > Date.parse(confirmedAt))
    return "Recorded sent time is after confirmation. Verify the actual sent time.";
  if (sent > Date.now())
    return "Recorded sent time is in the future. Verify the actual sent time.";
  return null;
}
export function subscriptionActive(company: {
  subscription_status: string;
  subscription_starts_on: string | null;
  subscription_ends_on: string | null;
  timezone: string;
}) {
  const today = businessToday(company.timezone);
  return (
    ["trial", "active"].includes(company.subscription_status) &&
    (!company.subscription_starts_on ||
      company.subscription_starts_on <= today) &&
    (!company.subscription_ends_on || company.subscription_ends_on >= today)
  );
}
