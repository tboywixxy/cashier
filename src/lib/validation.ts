export class InputError extends Error {}

export function required(
  value: FormDataEntryValue | null,
  label: string,
  max = 500,
) {
  const text = String(value ?? "").trim();
  if (!text) throw new InputError(`Enter ${label.toLowerCase()}.`);
  if (text.length > max)
    throw new InputError(`${label} must be ${max} characters or fewer.`);
  return text;
}
export function optional(value: FormDataEntryValue | null, max = 500) {
  const text = String(value ?? "").trim();
  if (text.length > max) throw new InputError(`Use ${max} characters or fewer.`);
  return text;
}
export function uuid(value: FormDataEntryValue | null, label: string) {
  const text = required(value, label, 36);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      text,
    )
  )
    throw new InputError(`Select a valid ${label.toLowerCase()}.`);
  return text;
}
export function date(value: FormDataEntryValue | null) {
  const text = required(value, "Date", 10);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
    Number.isNaN(Date.parse(`${text}T00:00:00Z`))
  )
    throw new InputError("Choose a valid date.");
  return text;
}
export function amount(value: FormDataEntryValue | null, allowZero = false) {
  const text = required(value, "Amount", 24);
  if (
    !/^(?:0|[1-9]\d{0,17})(?:\.\d{1,2})?$/.test(text) ||
    (!allowZero && /^0(?:\.0{1,2})?$/.test(text))
  )
    throw new InputError("Enter an amount greater than zero, with up to two decimal places.");
  return text;
}
export function email(value: FormDataEntryValue | null) {
  const text = required(value, "Email", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text))
    throw new InputError("Enter a valid email address.");
  return text;
}
export function errorMessage(
  error: unknown,
  fallback = "Something went wrong. Please try again.",
): string {
  if (error instanceof InputError) return error.message;
  if (!error || typeof error !== "object") return fallback;
  const item = error as { code?: unknown; message?: unknown; status?: unknown };
  const code = String(item.code ?? "").toLowerCase();
  const message = typeof item.message === "string" ? item.message : "";
  const lower = message.toLowerCase();

  if (code === "23505" || /already registered|already exists|duplicate key/.test(lower))
    return "This record already exists. Check the details and try again.";
  if (code === "23503")
    return "A related record could not be found. Refresh the page and try again.";
  if (["23502", "23514", "22p02", "22001", "22003"].includes(code))
    return "Some details are invalid. Check the form and try again.";
  if (code === "pgrst116") return "That record could not be found. Refresh the page.";
  if (code === "42501" || code === "pgrst301" || item.status === 403 || lower === "forbidden")
    return "You don’t have access to do that. Ask an administrator if you need access.";
  if (code === "invalid_credentials" || /invalid login credentials/.test(lower))
    return "The email or password is incorrect. Please try again.";
  if (code === "email_not_confirmed" || /email not confirmed/.test(lower))
    return "Check your email and confirm your account before signing in.";
  if (code === "otp_expired" || /token.*expired|link.*expired/.test(lower))
    return "This link has expired. Request a new invitation or reset link.";
  if (code === "weak_password" || /password.*(weak|short)/.test(lower))
    return "Choose a stronger password with at least 12 characters.";
  if (code === "over_email_send_rate_limit" || /email rate limit exceeded/.test(lower))
    return "This project's email sending limit has been reached. Try again later or ask the owner to configure SMTP.";
  if (item.status === 429 || /rate limit|too many requests/.test(lower))
    return "Supabase is temporarily limiting requests. Wait a few minutes and try again.";
  if (/fetch failed|failed to fetch|network|timeout|timed out|connection/.test(lower))
    return "Connection lost. Check your internet and try again.";

  const databaseMessages: Record<string, string> = {
    "this report can no longer be edited by the cashier": "This report can no longer be edited.",
    "invalid confirmer balance": "Choose an active balance type and try again.",
    "inactive balance type": "That balance type is no longer available. Refresh the page and choose another.",
    "invalid confirmer": "Choose an active confirmer from your team.",
    "invalid cashier": "Choose an active cashier from your team.",
    "invalid report cashier": "This cashier is no longer active. Refresh the page.",
    "receipt must match assigned funding and balance type": "The receipt must use the funding’s assigned balance type.",
    "allocation does not belong to cashier": "This allocation belongs to a different cashier. Refresh the page.",
    "report line company mismatch": "The report could not be saved. Refresh the page and try again.",
    "submitted financial entries are immutable; add a correction": "Submitted entries cannot be edited. Add a correction instead.",
    "invalid correction target": "That entry could not be found. Refresh the page and try again.",
    "not allowed to correct this entry": "You don’t have access to correct this entry.",
    "correction must change the amount": "Enter a new amount that differs from the original.",
    "invalid subscription": "Check the subscription status and dates, then try again.",
    "company not found": "That company could not be found. Refresh the page.",
    "invalid timezone or role": "Choose a valid timezone. Only a company admin can change it.",
    "invalid report or subscription": "This report cannot be submitted right now. Check your subscription and report details.",
    "invalid amount precision": "Use amounts with up to two decimal places.",
    "invalid report line": "Check that each report amount and balance type is valid.",
  };
  if (databaseMessages[lower]) return databaseMessages[lower];

  const appMessages: Record<string, string> = {
    "Invalid status": "Choose a valid status.",
    "Invalid staff role": "Choose a valid staff role.",
    "Invalid period": "Choose morning or night.",
    "Invalid balance stage": "Choose starting or closing balance.",
    "Choose an image smaller than 900 KB": "Choose an image smaller than 900 KB.",
    "Choose a PNG, JPEG, or WebP image": "Choose a PNG, JPEG, or WebP image.",
    "Invalid entry type": "Choose a valid entry type.",
    "Invalid decimal amount": "Enter a valid amount with up to two decimal places.",
    "Invitation failed": "We couldn’t send the invitation. Please try again.",
    "Company was not created": "We couldn’t create the company. Please try again.",
    "End date must be on or after start date": "Choose an end date on or after the start date.",
    "You cannot deactivate your own account": "You cannot deactivate your own account.",
    "Staff member not found": "That staff member could not be found. Refresh the page.",
    "Describe the difference": "Describe the difference before submitting.",
    "Select unique balance types": "Choose each balance type only once.",
    "Missing report amounts": "Enter an amount for every balance type.",
    "Use at least 12 characters": "Use at least 12 characters for your password.",
    "Passwords do not match": "The passwords do not match. Please try again.",
    "The link has expired. Request a new invitation or reset link.": "The link has expired. Request a new invitation or reset link.",
    "This action is not available to your role": "You don’t have access to do that.",
  };
  if (appMessages[message]) return appMessages[message];
  return fallback;
}
