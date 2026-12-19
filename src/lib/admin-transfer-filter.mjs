export function transferDirection(tab, direction) {
  if (["all", "funding", "allocation"].includes(direction)) return direction;
  return tab === "cashier-transfers" ? "allocation" : "all";
}

export function transferMatchesDirection(kind, direction) {
  return direction === "all" || kind === direction;
}

export function preserveTransferFilters(source, target) {
  const direction = source.get("direction");
  const query = source.get("q");
  if (["all", "funding", "allocation"].includes(direction)) target.set("direction", direction);
  if (query && query.length <= 100) target.set("q", query);
}
