import test from "node:test";
import assert from "node:assert/strict";
import { transferDirection, transferMatchesDirection, preserveTransferFilters } from "../src/lib/admin-transfer-filter.mjs";

test("legacy cashier transfer links retain their direction and allow changing it", () => {
  assert.equal(transferDirection("cashier-transfers"), "allocation");
  assert.equal(transferDirection("cashier-transfers", "all"), "all");
  assert.equal(transferDirection("transfers", "invalid"), "all");
  assert.equal(transferDirection("transfers", "funding"), "funding");
});

test("return filters preserve valid values and discard invalid or oversized input", () => {
  const valid = new URLSearchParams();
  preserveTransferFilters(new URLSearchParams("direction=allocation&q=QA-TEST"), valid);
  assert.equal(valid.toString(), "direction=allocation&q=QA-TEST");
  const invalid = new URLSearchParams();
  preserveTransferFilters(new URLSearchParams({ direction: "other", q: "x".repeat(101), next: "//external" }), invalid);
  assert.equal(invalid.toString(), "");
});

test("direction filtering includes both kinds by default and only the requested kind otherwise", () => {
  assert.deepEqual(["funding", "allocation"].filter((kind) => transferMatchesDirection(kind, "all")), ["funding", "allocation"]);
  assert.deepEqual(["funding", "allocation"].filter((kind) => transferMatchesDirection(kind, "funding")), ["funding"]);
  assert.deepEqual(["funding", "allocation"].filter((kind) => transferMatchesDirection(kind, "allocation")), ["allocation"]);
});
