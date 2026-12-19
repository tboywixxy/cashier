import test from "node:test";
import assert from "node:assert/strict";
import { meaningfulReviewNote, missingReviewNotes, reviewApprovalDisabled, reviewBlockReason } from "../src/lib/shift-review-readiness.mjs";

const rows = [
  { id: "naira", expected: "78.00", actual: "78.00", needsNote: false },
  { id: "mtn", expected: "10.00", actual: "0.00", needsNote: true },
  { id: "airtel", expected: "5.00", actual: "2.00", needsNote: true },
];

test("approval stays blocked when reconciliation status or closing data is unavailable", () => {
  assert.match(reviewBlockReason({ capabilityReady: false, exclusionStatusKnown: true, isClosing: true, rows }), /database update/);
  assert.match(reviewBlockReason({ capabilityReady: true, exclusionStatusKnown: false, isClosing: true, rows }), /status is unavailable/);
  assert.match(reviewBlockReason({ capabilityReady: true, exclusionStatusKnown: true, isClosing: true, rows: [{ ...rows[0], expected: null }] }), /incomplete/);
  assert.match(reviewBlockReason({ capabilityReady: true, exclusionStatusKnown: true, isClosing: true, rows: [] }), /incomplete/);
  assert.equal(reviewBlockReason({ capabilityReady: true, exclusionStatusKnown: true, isClosing: true, rows }), null);
});

test("each difference needs a nonblank note and excluded transfers need acknowledgement", () => {
  const notes = { mtn: "Count checked", airtel: "  " };
  assert.deepEqual(missingReviewNotes(rows, notes).map((row) => row.id), ["airtel"]);
  assert.equal(reviewApprovalDisabled(null, rows, notes, false, false), true);
  notes.airtel = "Device checked";
  assert.equal(reviewApprovalDisabled(null, rows, notes, true, false), true);
  assert.equal(reviewApprovalDisabled(null, rows, notes, true, true), false);
  assert.equal(reviewApprovalDisabled("Unavailable", rows, notes, true, true), true);
});

test("review explanations reject trivial input", () => {
  for (const note of ["x", "aaaaaaaaaaaa", "... ... ...", "too short"]) assert.equal(meaningfulReviewNote(note), false);
  assert.equal(meaningfulReviewNote("Count checked"), true);
});
