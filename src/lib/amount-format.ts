/** Group the whole-number digits without changing the stored decimal value. */
export function formatAmount(value: string | number | null | undefined): string {
  if (value == null) return "";
  const text = String(value);
  if (!/^-?\d+(?:\.\d*)?$/.test(text)) return text;
  const [whole, fraction] = text.split(".");
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${fraction === undefined ? "" : `.${fraction}`}`;
}

/** Whole amounts need no decimal suffix in editable fields. Database numerics may arrive as JSON numbers. */
export function amountInputValue(value: string | number | null | undefined): string {
  return String(value ?? "").replace(/\.00$/, "");
}

/** Currency depends on the named balance type; amounts are never converted. */
export function balanceCurrencySymbol(typeName: string | null | undefined): string {
  switch (typeName?.trim().toLowerCase()) {
    case "naira": return "₦";
    case "mtn":
    case "voda":
    case "telecel": return "GH₵";
    default: return "";
  }
}

export function formatBalanceAmount(value: string | number | null | undefined, typeName: string | null | undefined): string {
  if (value == null) return "";
  const text = String(value);
  const formatted = formatAmount(text);
  const symbol = balanceCurrencySymbol(typeName);
  if (!symbol || !/^-?\d+(?:\.\d*)?$/.test(text)) return formatted;
  return formatted.startsWith("-") ? `-${symbol}${formatted.slice(1)}` : `${symbol}${formatted}`;
}
