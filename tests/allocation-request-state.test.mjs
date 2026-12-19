import test from "node:test";
import assert from "node:assert/strict";
import { consumeSavedAllocation } from "../src/lib/allocation-request-state.mjs";

test("only the exact saved allocation clears its retry key", () => {
  const values = new Map([["key", "pending-request"]]);
  const storage = { getItem: key => values.get(key) ?? null, removeItem: key => values.delete(key) };
  const unrelated = new URL("https://example.test/dashboard?success=Other+action+saved");
  assert.equal(consumeSavedAllocation(storage, "key", unrelated), false);
  assert.equal(values.get("key"), "pending-request");
  const old = new URL("https://example.test/dashboard?allocation_saved=old-request");
  assert.equal(consumeSavedAllocation(storage, "key", old), true);
  assert.equal(values.get("key"), "pending-request");
  assert.equal(old.searchParams.has("allocation_saved"), false);
  const saved = new URL("https://example.test/dashboard?allocation_saved=pending-request&success=Saved");
  assert.equal(consumeSavedAllocation(storage, "key", saved), true);
  assert.equal(values.has("key"), false);
  assert.equal(saved.searchParams.get("success"), "Saved");
});
