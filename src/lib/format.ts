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
export function displayTime(value: string, timezone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: timezone,
  }).format(new Date(value));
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
