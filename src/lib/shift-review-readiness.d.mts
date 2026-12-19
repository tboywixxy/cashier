type Row = { id: string; expected: string | null; actual: string | null; needsNote: boolean };
export function reviewBlockReason(args: { capabilityReady: boolean; exclusionStatusKnown: boolean; isClosing: boolean; rows: Row[] }): string | null;
export function missingReviewNotes<T extends Row>(rows: T[], notes: Record<string, string>): T[];
export function reviewApprovalDisabled(blockedReason: string | null, rows: Row[], notes: Record<string, string>, hasExclusions: boolean, acknowledged: boolean): boolean;

export function meaningfulReviewNote(value: string | undefined): boolean;
