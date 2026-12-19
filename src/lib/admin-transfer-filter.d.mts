export function transferDirection(tab?: string, direction?: string): "all" | "funding" | "allocation";
export function transferMatchesDirection(kind: "funding" | "allocation", direction: string): boolean;
export function preserveTransferFilters(source: URLSearchParams, target: URLSearchParams): void;
