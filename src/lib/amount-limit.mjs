import { cents } from './money.mjs';

// Remove separators only when they form an unambiguous grouped number.
export function ungroupAmount(value) {
  return /^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(value) ? value.replaceAll(',', '') : value;
}

/** Return a numeric draft, or reject text and unsupported notation. */
export function numericAmountEntry(value) {
  const raw = value.replaceAll(',', '');
  return /^\d*(?:\.\d{0,2})?$/.test(raw) ? raw : null;
}

export function amountLimitError(value, min, max) {
  if (!value) return '';
  if (/[-−]/.test(value)) return 'Negative amounts are not allowed.';
  if (/\.\d{3,}/.test(value)) return 'Use no more than two decimal places.';
  if (!/^(0|[1-9]\d{0,17})(?:\.\d{1,2})?$/.test(value)) return 'Enter a valid amount with up to two decimal places.';
  const amount = cents(value);
  if (min && amount < cents(min)) return `Enter at least ${min}.`;
  if (max && amount > cents(max)) return `Amount exceeds the available limit of ${max}.`;
  return '';
}
