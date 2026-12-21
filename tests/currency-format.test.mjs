import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/amount-format.ts", import.meta.url), "utf8");
const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const loaded = { exports: {} };
runInThisContext(`(function(module, exports) { ${output}\n})`)(loaded, loaded.exports);
const { formatBalanceAmount, balanceCurrencySymbol } = loaded.exports;

test("balance amounts use the requested currency without conversion or rounding", () => {
  assert.equal(formatBalanceAmount("1234.50", "Naira"), "₦1,234.50");
  assert.equal(formatBalanceAmount("1234.50", "MTN"), "GH₵1,234.50");
  assert.equal(formatBalanceAmount("-999999999999999999.99", "voda"), "-GH₵999,999,999,999,999,999.99");
  assert.equal(formatBalanceAmount("0.00", "  naira "), "₦0.00");
  assert.equal(formatBalanceAmount(null, "Naira"), "");
  assert.equal(formatBalanceAmount("Not set", "MTN"), "Not set");
  assert.equal(formatBalanceAmount("1234.00", "Other"), "1,234.00");
  assert.equal(balanceCurrencySymbol("Moniepoint"), "");
});
