import test from "node:test";
import assert from "node:assert/strict";
import { amountLimitError } from "../src/lib/amount-limit.mjs";

test("amount limits reject over-allocation without changing the entered value", () => {
  const entered = "100.01";
  assert.match(amountLimitError(entered, "0.01", "100.00"), /exceeds/);
  assert.equal(entered, "100.01");
  assert.equal(amountLimitError("100.00", "0.01", "100.00"), "");
  assert.equal(amountLimitError("0.01", "0.01", "100.00"), "");
  assert.match(amountLimitError("0", "0.01", "100.00"), /at least/);
  assert.match(amountLimitError("999999999999999999.99", "0.01", "999999999999999999.98"), /exceeds/);
});

test("funding entry requires a positive amount while zero remains valid where explicitly permitted", () => {
  assert.match(amountLimitError("0.00", "0.01"), /at least/);
  assert.equal(amountLimitError("0.01", "0.01"), "");
  assert.equal(amountLimitError("0.00", "0"), "");
});
