/** Group the whole-number digits without changing the stored decimal value. */
export function formatAmount(value: string | number | null | undefined): string {
  if (value == null) return "";
  const text = String(value);
  if (!/^-?\d+(?:\.\d*)?$/.test(text)) return text;
  const [whole, fraction] = text.split(".");
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${fraction === undefined ? "" : `.${fraction}`}`;
}
