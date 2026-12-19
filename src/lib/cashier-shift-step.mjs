export function defaultCashierShiftStep(status, pendingCount, hasReport) {
  if (!status || status === "assigned" || status === "handover_review") return "opening";
  if (pendingCount > 0) return "confirm";
  if (status === "open" && !hasReport) return "confirm";
  return "closing";
}
