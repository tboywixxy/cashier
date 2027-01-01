import { InputError } from "@/lib/validation";

export const VODA_STAFF_SETUP_MESSAGE = "Voda reporting setup is incomplete. Ask your administrator to finish the database update, then refresh this page.";
export const VODA_ADMIN_SETUP_MESSAGE = "The Voda database update (migration 050) has not been applied or is not visible yet. Apply the complete 202701010050_admin_voda_to_cashiers.sql migration, then refresh this page.";

export function isMissingVodaRouting(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const item = error as { code?: unknown; message?: unknown };
  const code = String(item.code ?? "").toUpperCase();
  return ["42703", "PGRST204", "PGRST202"].includes(code)
    && /confirmer_enabled|admin_set_voda_sent/i.test(String(item.message ?? ""));
}

export function vodaRoutingError(error: unknown, admin = false): unknown {
  return isMissingVodaRouting(error)
    ? new InputError(admin ? VODA_ADMIN_SETUP_MESSAGE : VODA_STAFF_SETUP_MESSAGE)
    : error;
}
