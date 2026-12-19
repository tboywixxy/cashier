import { cents } from "./money.mjs";

export function reconciledBalance(opening, received, distributed, closing) {
  const expected = calculatedClosing(opening, received, distributed);
  return { expected, difference: cents(closing) - expected };
}

export function calculatedClosing(opening, received, reported) {
  return cents(opening) + received.reduce((sum, value) => sum + cents(value), 0n) - reported.reduce((sum, value) => sum + cents(value), 0n);
}

export function formatSignedCents(value) {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  return `${negative ? "-" : ""}${(absolute / 100n).toLocaleString("en-US")}.${(absolute % 100n).toString().padStart(2, "0")}`;
}
