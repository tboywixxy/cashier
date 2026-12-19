import test from "node:test";
import assert from "node:assert/strict";
import { defaultCashierShiftStep } from "../src/lib/cashier-shift-step.mjs";

test("cashier home prioritizes confirmations and the unfinished shift stage", () => {
  assert.equal(defaultCashierShiftStep("open", 1, false), "confirm");
  assert.equal(defaultCashierShiftStep("assigned", 1, false), "opening");
  assert.equal(defaultCashierShiftStep(undefined, 0, false), "opening");
  assert.equal(defaultCashierShiftStep("assigned", 0, false), "opening");
  assert.equal(defaultCashierShiftStep("handover_review", 0, false), "opening");
  assert.equal(defaultCashierShiftStep("open", 0, false), "confirm");
  assert.equal(defaultCashierShiftStep("open", 0, true), "closing");
  assert.equal(defaultCashierShiftStep("closing_review", 0, true), "closing");
  assert.equal(defaultCashierShiftStep("closed", 0, true), "closing");
});
