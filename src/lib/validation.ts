export function required(
  value: FormDataEntryValue | null,
  label: string,
  max = 500,
) {
  const text = String(value ?? "").trim();
  if (!text || text.length > max)
    throw new Error(`${label} is required (maximum ${max} characters)`);
  return text;
}
export function optional(value: FormDataEntryValue | null, max = 500) {
  const text = String(value ?? "").trim();
  if (text.length > max) throw new Error(`Maximum ${max} characters`);
  return text;
}
export function uuid(value: FormDataEntryValue | null, label: string) {
  const text = required(value, label, 36);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      text,
    )
  )
    throw new Error(`Invalid ${label}`);
  return text;
}
export function date(value: FormDataEntryValue | null) {
  const text = required(value, "Date", 10);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
    Number.isNaN(Date.parse(`${text}T00:00:00Z`))
  )
    throw new Error("Invalid date");
  return text;
}
export function amount(value: FormDataEntryValue | null, allowZero = false) {
  const text = required(value, "Amount", 24);
  if (
    !/^(?:0|[1-9]\d{0,17})(?:\.\d{1,2})?$/.test(text) ||
    (!allowZero && /^0(?:\.0{1,2})?$/.test(text))
  )
    throw new Error("Enter a positive amount with up to two decimal places");
  return text;
}
export function email(value: FormDataEntryValue | null) {
  const text = required(value, "Email", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text))
    throw new Error("Enter a valid email address");
  return text;
}
export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong";
}
