/** Group the whole-number digits without changing the stored decimal value. */
export function formatAmount(value: string | number | null | undefined): string {
  if (value == null) return "";
  const text = String(value);
  if (!/^-?\d+(?:\.\d*)?$/.test(text)) return text;
  const [whole, fraction] = text.split(".");
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${fraction === undefined ? "" : `.${fraction}`}`;
}

/** Keep only a nonnegative amount with at most two decimal places. */
export function cleanAmountInput(value: string): string {
  const cleaned = value.replace(/[^\d.]/g, "");
  const dot = cleaned.indexOf(".");
  const whole = (dot < 0 ? cleaned : cleaned.slice(0, dot)).slice(0, 18).replace(/^0+(?=\d)/, "");
  const fraction = dot < 0 ? "" : cleaned.slice(dot + 1).replaceAll(".", "").slice(0, 2);
  return `${whole || (dot >= 0 ? "0" : "")}${dot < 0 ? "" : `.${fraction}`}`;
}
