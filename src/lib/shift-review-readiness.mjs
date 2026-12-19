export function reviewBlockReason({ capabilityReady, exclusionStatusKnown, isClosing, rows }) {
  if (!capabilityReady) return "Approval is unavailable until the shift review database update is installed.";
  if (!exclusionStatusKnown) return "Reconciliation status is unavailable. Approval is disabled until exclusion records can be checked.";
  if (!rows.length || (isClosing && rows.some((row) => row.expected === null || row.actual === null)))
    return "Reconciliation is incomplete. A linked report and actual closing balance are required for every balance type before approval.";
  return null;
}

export function meaningfulReviewNote(value) {
  const normalized = (value ?? "").trim().replace(/\s+/gu, " ");
  return Array.from(normalized).length >= 12 && normalized.split(" ").filter((word) => /[\p{L}\p{N}]/u.test(word)).length >= 2;
}

export function missingReviewNotes(rows, notes) {
  return rows.filter((row) => row.needsNote && !meaningfulReviewNote(notes[row.id]));
}

export function reviewApprovalDisabled(blockedReason, rows, notes, hasExclusions, acknowledged) {
  return Boolean(blockedReason) || !rows.length || missingReviewNotes(rows, notes).length > 0 || (hasExclusions && !acknowledged);
}
