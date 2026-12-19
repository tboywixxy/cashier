export function reconciledBalance(opening: string, received: string[], distributed: string[], closing: string): { expected: bigint; difference: bigint };
export function calculatedClosing(opening: string, received: string[], reported: string[]): bigint;
export function formatSignedCents(value: bigint): string;
