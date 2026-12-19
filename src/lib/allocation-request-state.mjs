/** A success marker only acknowledges the exact in-flight allocation. */
export function consumeSavedAllocation(storage, key, url) {
  const saved = url.searchParams.get("allocation_saved");
  if (!saved) return false;
  if (storage.getItem(key) === saved) storage.removeItem(key);
  url.searchParams.delete("allocation_saved");
  return true;
}
