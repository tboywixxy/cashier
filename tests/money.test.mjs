import test from "node:test";
import assert from "node:assert/strict";
import { cents, sameAmount } from "../src/lib/money.mjs";

test("compares decimal values exactly despite display formatting", () => {
  assert.equal(sameAmount("100", "100.00"), true);
  assert.equal(sameAmount("100.01", "100.00"), false);
  assert.equal(cents("999999999999999999.99"), 99999999999999999999n);
});
test("rejects precision loss and invalid amounts", () => {
  for (const value of ["1.001", "-2", "1e4", "abc"])
    assert.throws(() => cents(value));
});
