import test from "node:test";
import assert from "node:assert/strict";
import { calculatedClosing, formatSignedCents, reconciledBalance } from "../src/lib/reconciliation.mjs";

test("reconciles the sample without treating transfers as income twice", () => {
  const naira = reconciledBalance("2181153.62", ["20000000.00"], ["6000000", "1000000", "6000000", "4000000", "3000000"], "2178162.62");
  assert.equal(formatSignedCents(naira.expected), "2,181,153.62");
  assert.equal(formatSignedCents(naira.difference), "-2,991.00");
  const mtn = reconciledBalance("30999.15", ["150000"], ["30000", "45000", "15000", "45000", "15000"], "30999.15");
  assert.equal(formatSignedCents(mtn.difference), "0.00");
});

test("calculates closing from opening, confirmed receipts, and reported amount using cents", () => {
  assert.equal(formatSignedCents(calculatedClosing("50.25", ["12000.10", "5.05"], ["11500.30"])), "555.10");
  assert.equal(formatSignedCents(calculatedClosing("10.00", [], ["15.00"])), "-5.00");
});
