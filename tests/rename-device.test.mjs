import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function load(file, dependencies = {}) {
  const source = readFileSync(new URL("../src/" + file, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  new Function("exports", "require", code)(exports, name => {
    if (!(name in dependencies)) throw new Error("Unexpected dependency " + name);
    return dependencies[name];
  });
  return exports;
}
const validation = load("lib/validation.ts");
const deviceId = "00000000-0000-4000-8000-000000000001";
function setup({ role = "company_admin", company = "company-a", found = true, error = null } = {}) {
  const writes = [], filters = [], refreshes = [];
  let clients = 0;
  const query = {
    update(value) { writes.push(value); return query; },
    eq(...args) { filters.push(args); return query; },
    select(value) { assert.equal(value, "id"); return query; },
    async maybeSingle() { return { data: found ? { id: deviceId } : null, error }; },
  };
  const action = load("app/dashboard/device-actions.ts", {
    "next/cache": { revalidatePath: (...args) => refreshes.push(args) },
    "@/lib/auth": { async requireActor(roles) {
      assert.deepEqual(roles, ["company_admin"]);
      if (!roles.includes(role)) throw Error("Forbidden");
      return { actor: { company_id: company } };
    } },
    "@/lib/supabase/admin": { createAdminClient() { clients++; return { from(table) { assert.equal(table, "devices"); return query; } }; } },
    "@/lib/validation": validation,
  }).renameDevice;
  return { action, writes, filters, refreshes, clients: () => clients };
}
const form = (name, id = deviceId) => {
  const result = new FormData();
  result.set("name", name); result.set("device_id", id);
  result.set("company_id", "forged-company");
  return result;
};
test("rename changes only the name, scopes by verified company and refreshes dashboard views", async () => {
  const fixture = setup();
  assert.deepEqual(await fixture.action(form("  Front desk  ")), { error: null });
  assert.deepEqual(fixture.writes, [{ name: "Front desk" }]);
  assert.deepEqual(fixture.filters, [["id", deviceId], ["company_id", "company-a"]]);
  assert.deepEqual(fixture.refreshes, [["/dashboard", "layout"]]);
});
test("invalid input and unauthorized roles cannot obtain a privileged database client", async () => {
  for (const [name, id] of [["  ", deviceId], ["x".repeat(81), deviceId], ["Valid", "bad-id"]]) {
    const fixture = setup();
    assert.ok((await fixture.action(form(name, id))).error);
    assert.equal(fixture.clients(), 0);
  }
  for (const role of ["cashier", "confirmer", "platform_admin"]) {
    const fixture = setup({ role });
    await assert.rejects(fixture.action(form("New name")), /Forbidden/);
    assert.equal(fixture.clients(), 0);
  }
  const noCompany = setup({ company: null });
  assert.ok((await noCompany.action(form("New name"))).error);
  assert.equal(noCompany.clients(), 0);
});
test("missing, inaccessible and duplicate devices return useful errors without reporting success", async () => {
  for (const [options, expected] of [[{ found: false }, /not found/], [{ error: { code: "23505" } }, /already exists/], [{ error: { message: "fetch failed" } }, /Connection lost/]]) {
    const fixture = setup(options);
    assert.match((await fixture.action(form("Device 2"))).error, expected);
    assert.equal(fixture.refreshes.length, 0);
  }
});
