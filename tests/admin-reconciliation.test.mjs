import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as money from "../src/lib/money.mjs";

const source = readFileSync(new URL("../src/lib/admin-reconciliation.ts", import.meta.url), "utf8");
const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const loaded = { exports: {} };
runInThisContext(`(function(module, exports, require) { ${output}\n})`)(loaded, loaded.exports, () => money);
const { buildReconciliation, decimal, summarizeComparisons } = loaded.exports;
const shift = { id: "s1", device_id: "d1", cashier_id: "cashier", period: "morning", status: "finished" };
const funding = (id, person, amount, period = "morning", type = "naira") => ({ id, confirmer_id: person, amount, period, balance_type_id: type, created_by: "admin" });
const allocation = (id, sender, amount, shiftId = "s1") => ({ id, created_by: sender, cashier_id: "cashier", amount, device_shift_id: shiftId, balance_type_id: "naira" });
const report = (actor, amount, shiftId = null, period = "morning", type = "naira") => ({ actor_id: actor, received: amount, remaining: "0", shift_id: shiftId, period, balance_type_id: type });
const build = (input) => buildReconciliation({ fundings: [], allocations: [], shifts: [shift], reports: [], wallets: [], corrections: new Map(), excluded: new Set(), ...input });

test("missing report is not treated as zero; an explicit zero is compared", () => {
  const input = { fundings: [funding("f1", "c1", "10")] };
  assert.equal(build(input)[0].status, "missing");
  assert.equal(build(input)[0].difference, null);
  const row = build({ ...input, reports: [report("c1", "0")] })[0];
  assert.equal(row.status, "difference");
  assert.equal(row.difference, -1000n);
});

test("two confirmers sending to one shift are compared to one cashier report", () => {
  const rows = build({ allocations: [allocation("a1", "c1", "10"), allocation("a2", "c2", "20")], reports: [report("cashier", "30", "s1")] });
  const cashiers = rows.filter((row) => row.stage === "cashier");
  assert.equal(cashiers.length, 1);
  assert.equal(cashiers[0].sent, 3000n);
  assert.equal(cashiers[0].status, "matched");
  assert.equal(rows.filter((row) => row.stage === "confirmer").length, 2);
});

test("admin Voda reaches the cashier without creating a phantom confirmer report", () => {
  const rows = build({
    allocations: [allocation("a1", "admin", "30"), allocation("a2", "c1", "10")],
    adminSenderIds: new Set(["admin"]),
    reports: [report("cashier", "40", "s1")],
  });
  assert.equal(rows.some(row => row.stage === "confirmer" && row.personId === "admin"), false);
  assert.equal(rows.find(row => row.stage === "confirmer").personId, "c1");
  assert.equal(rows.find(row => row.stage === "cashier").sent, 4000n);
  assert.equal(rows.find(row => row.stage === "cashier").status, "matched");
});

test("morning, night, devices and money types never offset each other", () => {
  const rows = build({ fundings: [funding("f1", "c1", "10"), funding("f2", "c1", "10", "night"), funding("f3", "c1", "10", "morning", "voda")], reports: [report("c1", "9"), report("c1", "11", null, "night"), { ...report("c1", "10", null, "morning", "voda"), remaining: "10" }] });
  assert.equal(rows.length, 3);
  assert.deepEqual(summarizeComparisons(rows), { short: 100n, excess: 100n, matched: 1, missing: 0, review: 0 });
  const devices = build({ shifts: [shift, { ...shift, id: "s2", device_id: "d2" }], allocations: [allocation("a1", "c1", "10"), allocation("a2", "c1", "20", "s2")], reports: [report("cashier", "10", "s1"), report("cashier", "19", "s2")] }).filter((row) => row.stage === "cashier");
  assert.equal(devices.length, 2);
  assert.equal(devices.find((row) => row.shift.id === "s2").difference, -100n);
});

test("corrected amounts compare exactly while original records remain visible", () => {
  const row = build({ fundings: [funding("f1", "inactive-person", "999999999999999999.99")], corrections: new Map([["f1", "999999999999999999.98"]]), reports: [report("inactive-person", "999999999999999999.97")] })[0];
  assert.equal(row.difference, -1n);
  assert.equal(row.original, 99999999999999999999n);
  assert.equal(decimal(row.sent), "999999999999999999.98");
  assert.equal(decimal(row.difference), "-0.01");
  assert.equal(row.transfers[0].amount, "999999999999999999.99");
});

test("excluded and unlinked records force review even if the amounts match", () => {
  const row = build({ fundings: [funding("f1", "c1", "10")], excluded: new Set(["f1"]), reports: [report("c1", "0")] })[0];
  assert.equal(row.sent, 0n);
  assert.equal(row.status, "review");
  assert.equal(row.transfers.length, 1);
  assert.equal(summarizeComparisons([row]).matched, 0);
  const orphan = build({ allocations: [allocation("a1", "c1", "10", null)] }).find((row) => row.stage === "cashier");
  assert.equal(orphan.period, "unknown");
  assert.equal(orphan.status, "review");
});

test("reports without sent records and shifts without reports remain visible", () => {
  assert.equal(build({ reports: [report("c1", "5")] })[0].difference, 500n);
  const row = build({ wallets: [{ shift_id: "s1", balance_type_id: "naira", opening: null, received: "0", last_wallet: "10" }] })[0];
  assert.equal(row.status, "missing");
  assert.equal(row.report, undefined);
});

test("ambiguous latest reports fail instead of choosing an arbitrary one", () => {
  assert.throws(() => build({ reports: [report("c1", "1"), report("c1", "2")] }), /More than one latest report/);
});

test("mismatched cashier ownership cannot be reported as matched", () => {
  const row = build({ reports: [report("wrong-person", "0", "s1")] })[0];
  assert.equal(row.status, "review");
});

test("confirmer balance flags too much or too little money left even when receipt matches", () => {
  const input = { fundings: [funding("f1", "c1", "5")], allocations: [allocation("a1", "c1", "4")] };
  for (const [remaining, expected] of [["2", -100n], ["0", 100n], ["1", 0n]]) {
    const row = build({ ...input, reports: [{ ...report("c1", "5"), remaining }] }).find((entry) => entry.stage === "confirmer");
    assert.equal(row.difference, 0n);
    assert.equal(row.balanceDifference, expected);
    assert.equal(row.status, expected === 0n ? "matched" : "difference");
  }
});

test("opening balance and cashier money spent calculate expected closing and flag mismatches", () => {
  const confirmerRow = build({
    fundings: [funding("f1", "c1", "10")],
    allocations: [allocation("a1", "c1", "4")],
    reports: [{ ...report("c1", "10"), opening: "5", remaining: "11" }],
  }).find((entry) => entry.stage === "confirmer");
  assert.equal(confirmerRow.expectedClosing, 1100n);
  assert.equal(confirmerRow.balanceDifference, 0n);
  assert.equal(confirmerRow.status, "matched");

  const cashierMatched = build({
    allocations: [allocation("a1", "c1", "12")],
    reports: [{ ...report("cashier", "12", "s1"), opening: "10", spent: "3.5", remaining: "18.5" }],
  }).find((entry) => entry.stage === "cashier");
  assert.equal(cashierMatched.expectedClosing, 1850n);
  assert.equal(cashierMatched.balanceDifference, 0n);
  assert.equal(cashierMatched.status, "matched");

  const cashierOdd = build({
    allocations: [allocation("a1", "c1", "12")],
    reports: [{ ...report("cashier", "12", "s1"), opening: "10", spent: "3.5", remaining: "8" }],
  }).find((entry) => entry.stage === "cashier");
  assert.equal(cashierOdd.expectedClosing, 1850n);
  assert.equal(cashierOdd.balanceDifference, 1050n);
  assert.equal(cashierOdd.status, "difference");
});

test("unclaimed cashier shifts merge admin-edited reports cleanly without mismatch issues", () => {
  const unclaimedShift = { id: "s-open", device_id: "d3", cashier_id: null, period: "night", status: "assigned" };
  const rows = build({
    shifts: [unclaimedShift],
    allocations: [{ id: "a-open", created_by: "c1", cashier_id: null, amount: "798", device_shift_id: "s-open", balance_type_id: "mtn" }],
    reports: [{ actor_id: null, shift_id: "s-open", period: "night", balance_type_id: "mtn", opening: "100", received: "798", spent: "50", remaining: "848" }],
  });
  const cashierRow = rows.find((entry) => entry.stage === "cashier");
  assert.equal(cashierRow.personId, "unclaimed");
  assert.equal(cashierRow.issues.length, 0);
  assert.equal(cashierRow.sent, 79800n);
  assert.equal(cashierRow.expectedClosing, 84800n);
  assert.equal(cashierRow.balanceDifference, 0n);
  assert.equal(cashierRow.status, "matched");
});
