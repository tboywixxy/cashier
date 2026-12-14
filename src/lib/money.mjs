/** Compare decimal amount strings without converting them to floating point. */
export function cents(value) {
  const text = String(value);
  if (!/^(0|[1-9]\d{0,17})(?:\.(\d{1,2}))?$/.test(text))
    throw new Error("Invalid decimal amount");
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}
export function sameAmount(left, right) {
  return cents(left) === cents(right);
}
