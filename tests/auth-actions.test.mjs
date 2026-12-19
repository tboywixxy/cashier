import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { getAuthRedirectUrl } from "../src/lib/app-url.mjs";
import { completeAuthCallback } from "../src/lib/auth-callback.mjs";

const require = createRequire(import.meta.url);
const production = "https://edollar-group.netlify.app";
const productionEnv = { NODE_ENV: "production", APP_URL: production, NEXT_PUBLIC_APP_URL: production };

// Execute the actual server actions/page with framework and network boundaries
// replaced. This exercises their validation, ordering, profiles, and redirects
// without creating users or changing records in the production project.
function loadSource(file, dependencies = {}, env = productionEnv, browserWindow) {
  const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } });
  const loadedModule = { exports: {} };
  const loadDependency = name => {
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    if (name.startsWith("node:")) return require(name);
    throw new Error(`Unmocked dependency in ${file}: ${name}`);
  };
  runInThisContext(`(function(module, exports, require, process, console, window) { ${outputText}\n})`, { filename: file })(loadedModule, loadedModule.exports, loadDependency, { env }, { error() {} }, browserWindow);
  return loadedModule.exports;
}

const validation = loadSource("src/lib/validation.ts");
class Redirect extends Error {
  constructor(destination) { super(destination); this.destination = destination; }
}
const navigation = { redirect(destination) { throw new Redirect(destination); } };
const formData = fields => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
};
const redirectsTo = path => error => error instanceof Redirect && error.destination.startsWith(path);

function actionFixture(env = productionEnv, actorRole = "company_admin") {
  const calls = [];
  const writes = [];
  const actor = { id: "admin-id", company_id: "existing-company-id", full_name: "Existing admin", role: actorRole };
  const admin = {
    auth: { admin: {
      async inviteUserByEmail(...args) { calls.push(["invite", ...args]); return { data: { user: { id: "new-user-id" } }, error: null }; },
      async generateLink(...args) { calls.push(["generateLink", ...args]); return { data: { user: { id: "new-user-id" }, properties: { hashed_token: "test-hash" } }, error: null }; },
    } },
    from(table) {
      const query = {
        select() { return query; }, eq() { return query; }, limit() { return query; },
        insert(row) { writes.push({ table, row }); return query; },
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: { id: "new-company-id" }, error: null }),
        then(resolve, reject) { return Promise.resolve({ data: [], error: null }).then(resolve, reject); },
      };
      return query;
    },
  };
  const actions = loadSource("src/app/actions.ts", {
    "next/cache": { revalidatePath() {} },
    "next/navigation": navigation,
    "@/lib/auth": { async requireActor(roles) {
      if (!roles.includes(actor.role)) throw new Error("This action is not available to your role");
      return { actor };
    } },
    "@/lib/supabase/admin": { createAdminClient: () => admin },
    "@/lib/app-url.mjs": { getAuthRedirectUrl: () => getAuthRedirectUrl(env) },
    "@/lib/validation": validation,
    "@/lib/format": {}, "@/lib/cashier-allocations": {},
    "@/lib/money.mjs": {}, "@/lib/admin-transfer-filter.mjs": {},
  }, env);
  return { actions, calls, writes, actor };
}

test("cashier and confirmer invitations retain the actor's company, requested role, and audit metadata", async () => {
  for (const role of ["cashier", "confirmer", "company_admin"]) {
    const fixture = actionFixture();
    await assert.rejects(fixture.actions.inviteStaff(formData({ email: "New.Staff@example.com", full_name: "New staff", role })), redirectsTo("/dashboard/team?tab=invite&success="));
    assert.deepEqual(fixture.calls, [["invite", "new.staff@example.com", { redirectTo: `${production}/auth/confirm` }]]);
    assert.deepEqual(fixture.writes.find(item => item.table === "profiles").row, {
      id: "new-user-id", company_id: fixture.actor.company_id, full_name: "New staff", email: "new.staff@example.com", role,
    });
    const audit = fixture.writes.find(item => item.table === "audit_events").row;
    assert.equal(audit.company_id, fixture.actor.company_id);
    assert.equal(audit.affected_actor_id, "new-user-id");
    assert.deepEqual(audit.details, { role, email: "new.staff@example.com", affected_name: "New staff", actor_name: fixture.actor.full_name });
  }
});

test("invitation role checks reject non-admin actors and platform roles before any mutation", async () => {
  for (const [actorRole, invitedRole] of [["cashier", "cashier"], ["confirmer", "cashier"], ["company_admin", "platform_admin"]]) {
    const fixture = actionFixture(productionEnv, actorRole);
    await assert.rejects(fixture.actions.inviteStaff(formData({ email: "staff@example.com", full_name: "Staff", role: invitedRole })), redirectsTo("/dashboard/team?tab=invite&error="));
    assert.equal(fixture.calls.length + fixture.writes.length, 0);
  }
});

test("invalid production URL blocks both staff invitations and company creation before writes", async () => {
  const fixture = actionFixture({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: "http://localhost:3000" }, "platform_admin");
  await assert.rejects(fixture.actions.createCompany(formData({ name: "Company", contact_email: "contact@example.com", admin_email: "admin@example.com", admin_name: "Admin", starts_on: "2026-12-01", ends_on: "2027-12-01" })), redirectsTo("/dashboard?error="));
  assert.equal(fixture.calls.length + fixture.writes.length, 0);
  const staffFixture = actionFixture({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: "http://localhost:3000" });
  await assert.rejects(staffFixture.actions.inviteStaff(formData({ email: "staff@example.com", full_name: "Staff", role: "cashier" })), redirectsTo("/dashboard/team?tab=invite&error="));
  assert.equal(staffFixture.calls.length + staffFixture.writes.length, 0);
});

test("first company admin invitation uses production callback and its newly created company", async () => {
  const fixture = actionFixture(productionEnv, "platform_admin");
  await assert.rejects(fixture.actions.createCompany(formData({ name: "Company", contact_email: "contact@example.com", admin_email: "admin@example.com", admin_name: "Admin", starts_on: "2026-12-01", ends_on: "2027-12-01" })), redirectsTo("/dashboard?success="));
  assert.deepEqual(fixture.calls[0], ["invite", "admin@example.com", { redirectTo: `${production}/auth/confirm` }]);
  const profile = fixture.writes.find(item => item.table === "profiles").row;
  assert.equal(profile.company_id, "new-company-id");
  assert.equal(profile.role, "company_admin");
});

test("manual invitation links remain development-only and use the same configured callback", async () => {
  const productionFixture = actionFixture();
  assert.equal((await productionFixture.actions.createTestInviteLink({}, new FormData())).link, null);
  assert.equal(productionFixture.calls.length + productionFixture.writes.length, 0);
  const local = actionFixture({ NODE_ENV: "development", NEXT_PUBLIC_APP_URL: "http://localhost:3000" });
  const result = await local.actions.createTestInviteLink({}, formData({ email: "staff@example.com", full_name: "Staff", role: "confirmer" }));
  const url = new URL(result.link);
  assert.equal(url.origin, "http://localhost:3000");
  assert.equal(url.pathname, "/auth/confirm");
  assert.equal(url.searchParams.get("type"), "invite");
  assert.equal(local.writes.find(item => item.table === "profiles").row.role, "confirmer");
});

function passwordFixture(env = productionEnv, authenticated = true) {
  const calls = [];
  const actions = loadSource("src/app/auth-actions.ts", {
    "next/navigation": navigation,
    "@/lib/validation": validation,
    "@/lib/app-url.mjs": { getAuthRedirectUrl: () => getAuthRedirectUrl(env) },
    "@/lib/supabase/server": { createClient: async () => ({ auth: {
      async resetPasswordForEmail(...args) { calls.push(["reset", ...args]); return { error: null }; },
      async getClaims() { calls.push(["claims"]); return { data: { claims: authenticated ? { sub: "test-user" } : null } }; },
      async updateUser(...args) { calls.push(["update", ...args]); return { error: null }; },
    } }) },
  }, env);
  return { actions, calls };
}

test("password recovery emails use the production callback and fail closed on localhost", async () => {
  const fixture = passwordFixture();
  await assert.rejects(fixture.actions.requestReset(formData({ email: "Test@example.com" })), redirectsTo("/forgot-password?success="));
  assert.deepEqual(fixture.calls, [["reset", "test@example.com", { redirectTo: `${production}/auth/confirm` }]]);
  const invalid = passwordFixture({ NODE_ENV: "production", APP_URL: "http://localhost:3000" });
  await assert.rejects(invalid.actions.requestReset(formData({ email: "test@example.com" })), redirectsTo("/forgot-password?error="));
  assert.equal(invalid.calls.length, 0);
});

test("password setup requires a verified session, preserves metadata, and ends at the dashboard", async () => {
  const form = formData({ password: "test-only-long-password", confirm_password: "test-only-long-password" });
  const fixture = passwordFixture();
  await assert.rejects(fixture.actions.setPassword(form), redirectsTo("/dashboard"));
  assert.deepEqual(fixture.calls, [["claims"], ["update", { password: "test-only-long-password" }]]);
  const anonymous = passwordFixture(productionEnv, false);
  await assert.rejects(anonymous.actions.setPassword(form), redirectsTo("/set-password?error="));
  assert.deepEqual(anonymous.calls, [["claims"]]);
  for (const fields of [{ password: "short", confirm_password: "short" }, { password: "test-only-long-password", confirm_password: "different-password" }]) {
    const invalid = passwordFixture();
    await assert.rejects(invalid.actions.setPassword(formData(fields)), redirectsTo("/set-password?error="));
    assert.equal(invalid.calls.length, 0);
  }
});

test("the actual callback page scrubs tokens before SDK creation and handles a one-time code once", async () => {
  let effect;
  let sdkCreations = 0;
  let exchanges = 0;
  let finish;
  const finished = new Promise(resolve => { finish = resolve; });
  const location = new URL(`${production}/auth/confirm?code=one-time-code&type=recovery`);
  location.replace = destination => finish(destination);
  const browserWindow = { location, history: { replaceState: (_state, _unused, path) => { location.href = new URL(path, location).href; } } };
  const page = loadSource("src/app/auth/confirm/page.tsx", {
    "react/jsx-runtime": { jsx: () => null, jsxs: () => null },
    react: { useRef: value => ({ current: value }), useEffect: callback => { effect = callback; } },
    "@/components/ui": { Brand: () => null },
    "@/lib/auth-callback.mjs": { completeAuthCallback },
    "@supabase/ssr": { createBrowserClient() {
      sdkCreations++;
      assert.equal(location.search + location.hash, "", "SDK auto-detection must not see credentials");
      return { auth: {
        async exchangeCodeForSession(code) { assert.equal(code, "one-time-code"); exchanges++; return { data: { redirectType: "recovery" }, error: null }; },
        async getUser() { return { data: { user: { id: "test-user" } }, error: null }; },
      } };
    } },
  }, productionEnv, browserWindow);
  page.default();
  effect();
  effect();
  assert.equal(await finished, "/set-password");
  assert.equal(sdkCreations, 1);
  assert.equal(exchanges, 1);
});
