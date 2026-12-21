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

function actionFixture(env = productionEnv, actorRole = "company_admin", deletion = null) {
  const calls = [];
  const writes = [];
  const filters = [];
  const actor = { id: "admin-id", company_id: "existing-company-id", full_name: "Existing admin", role: actorRole };
  const admin = {
    auth: { admin: {
      async createUser(...args) { calls.push(["createUser", ...args]); return { data: { user: { id: "new-user-id" } }, error: null }; },
      async inviteUserByEmail(...args) { calls.push(["invite", ...args]); return { data: { user: { id: "new-user-id" } }, error: null }; },
      async generateLink(...args) { calls.push(["generateLink", ...args]); return { data: { user: { id: "new-user-id" }, properties: { hashed_token: "test-hash" } }, error: null }; },
    } },
    from(table) {
      const query = {
        select() { return query; }, eq() { return query; }, limit() { return query; },
        is(...args) { filters.push([table, ...args]); return query; },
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
      return { actor, supabase: {} };
    } },
    "@/lib/supabase/admin": { createAdminClient: () => admin },
    "@/lib/account-deletion": { getDeletionState: async () => deletion },
    "@/lib/app-url.mjs": { getAuthRedirectUrl: () => getAuthRedirectUrl(env) },
    "@/lib/validation": validation,
    "@/lib/format": {}, "@/lib/cashier-allocations": {},
    "@/lib/money.mjs": {}, "@/lib/admin-transfer-filter.mjs": {},
  }, env);
  return { actions, calls, writes, actor, filters };
}

test("new staff exclude completed deletion tombstones without changing company or role", async () => {
  const fixture = actionFixture(productionEnv, "company_admin", { staff: [], companies: [] });
  await assert.rejects(fixture.actions.inviteStaff(formData({ email: "old@example.com", full_name: "Returning staff", role: "cashier" })), redirectsTo("/dashboard/team?tab=invite&success="));
  assert.deepEqual(fixture.filters, [["profiles", "auth_deleted_at", null]]);
  assert.equal(fixture.writes.find(item => item.table === "profiles").row.role, "cashier");
  assert.equal(fixture.writes.find(item => item.table === "profiles").row.company_id, fixture.actor.company_id);
});

test("deletion capability fallback handles only a missing migration, never permission or network errors", async () => {
  const { getDeletionState } = loadSource("src/lib/account-deletion.ts");
  for (const code of ["PGRST202", "42883"]) {
    assert.equal(await getDeletionState({ rpc: async () => ({ error: { code } }) }), null);
  }
  for (const code of ["42501", "network_failure"]) {
    await assert.rejects(getDeletionState({ rpc: async () => ({ error: { code } }) }));
  }
});

test("deletion actions validate form and role, use caller JWT scope, and call Auth only after database authorization", async () => {
  const userId = "00000000-0000-4000-8000-000000000001";
  const targetId = "00000000-0000-4000-8000-000000000002";
  function fixture(role = "company_admin", { denied = false, completed = true, failure = false } = {}) {
    const calls = [];
    const actions = loadSource("src/app/account-actions.ts", {
      "next/cache": { revalidatePath(...args) { calls.push(["revalidate", ...args]); } },
      "next/navigation": navigation,
      "@/lib/auth": { async requireActor(roles) {
        if (!roles.includes(role)) throw new Error("not allowed");
        return { actor: { id: userId, role }, supabase: { async rpc(...args) {
          calls.push(["request", ...args]);
          return denied ? { error: { code: "42501" } } : { data: { id: "saved-request", user_ids: [targetId] }, error: null };
        } } };
      } },
      "@/lib/account-deletion": { getDeletionState: async () => ({ staff: [], companies: [] }) },
      "@/lib/supabase/admin": { createAdminClient() { calls.push(["service"]); return "server-client"; } },
      "@/lib/delete-auth-accounts.mjs": { async deleteAuthAccounts(admin, request) {
        calls.push(["delete", admin, request]);
        if (failure) throw new Error("private provider detail");
        return completed;
      } },
      "@/lib/validation": validation,
    });
    return { ...actions, calls };
  }
  const fields = { kind: "staff", target_id: targetId, expected_id: targetId, confirmation: "staff@example.test" };
  for (const role of ["cashier", "confirmer"]) {
    const f = fixture(role);
    await assert.rejects(f.deleteAccount({}, formData(fields)), /not allowed/);
    assert.equal(f.calls.length, 0);
  }
  for (const changes of [{ kind: "company" }, { target_id: "invalid" }, { expected_id: "invalid" }, { confirmation: "" }]) {
    const f = fixture();
    assert.ok((await f.deleteAccount({}, formData({ ...fields, ...changes }))).error);
    assert.equal(f.calls.length, 0);
  }
  const denied = fixture("company_admin", { denied: true });
  assert.ok((await denied.deleteAccount({}, formData(fields))).error);
  assert.deepEqual(denied.calls.map(call => call[0]), ["request"]);
  const good = fixture();
  await assert.rejects(good.deleteAccount({}, formData(fields)), redirectsTo("/dashboard/team?tab=members&success="));
  assert.deepEqual(good.calls.map(call => call[0]), ["request", "service", "delete", "revalidate"]);
  assert.deepEqual(good.calls[0].slice(1), ["request_account_deletion", {
    p_kind: "staff", p_target: targetId, p_confirmation: fields.confirmation, p_expected_ids: [targetId],
  }]);
  const platform = fixture("platform_admin");
  await assert.rejects(platform.deleteAccount({}, formData({ ...fields, kind: "company" })), redirectsTo("/dashboard?tab=companies&success="));
  for (const options of [{ completed: false }, { failure: true }]) {
    const partial = fixture("company_admin", options);
    const result = await partial.deleteAccount({}, formData(fields));
    assert.equal(result.pending, true);
    assert.match(result.error, /Access is blocked/);
    assert.ok(!result.error.includes("private provider detail"));
  }
});

test("staff creation keeps company, role, and audit data without sending email", async () => {
  for (const role of ["cashier", "confirmer", "company_admin"]) {
    const fixture = actionFixture();
    await assert.rejects(fixture.actions.inviteStaff(formData({ email: "New.Staff@example.com", full_name: "New staff", role })), redirectsTo("/dashboard/team?tab=invite&success="));
    assert.deepEqual(fixture.calls, [["createUser", { email: "new.staff@example.com", email_confirm: false, app_metadata: { password_setup_pending: true } }]]);
    assert.deepEqual(fixture.writes.find(item => item.table === "profiles").row, {
      id: "new-user-id", company_id: fixture.actor.company_id, full_name: "New staff", email: "new.staff@example.com", role,
    });
    const audit = fixture.writes.find(item => item.table === "audit_events").row;
    assert.equal(audit.company_id, fixture.actor.company_id);
    assert.equal(audit.affected_actor_id, "new-user-id");
    assert.deepEqual(audit.details, { role, email: "new.staff@example.com", affected_name: "New staff", actor_name: fixture.actor.full_name });
  }
});

test("staff creation role checks reject non-admin actors and platform roles before any mutation", async () => {
  for (const [actorRole, invitedRole] of [["cashier", "cashier"], ["confirmer", "cashier"], ["company_admin", "platform_admin"]]) {
    const fixture = actionFixture(productionEnv, actorRole);
    await assert.rejects(fixture.actions.inviteStaff(formData({ email: "staff@example.com", full_name: "Staff", role: invitedRole })), redirectsTo("/dashboard/team?tab=invite&error="));
    assert.equal(fixture.calls.length + fixture.writes.length, 0);
  }
});

test("company and staff creation do not depend on an email redirect", async () => {
  const env = { NODE_ENV: "production", NEXT_PUBLIC_APP_URL: "http://localhost:3000" };
  const fixture = actionFixture(env, "platform_admin");
  await assert.rejects(fixture.actions.createCompany(formData({ name: "Company", contact_email: "contact@example.com", admin_email: "admin@example.com", admin_name: "Admin", admin_password: "a-secure-password" })), redirectsTo("/dashboard?success="));
  assert.deepEqual(fixture.calls, [["createUser", { email: "admin@example.com", password: "a-secure-password", email_confirm: true }]]);
  assert.ok(!JSON.stringify(fixture.writes).includes("a-secure-password"));
  const staffFixture = actionFixture(env);
  await assert.rejects(staffFixture.actions.inviteStaff(formData({ email: "staff@example.com", full_name: "Staff", role: "cashier", password: "a-secure-password" })), redirectsTo("/dashboard/team?tab=invite&success="));
  assert.deepEqual(staffFixture.calls, [["createUser", { email: "staff@example.com", password: "a-secure-password", email_confirm: true }]]);
  assert.ok(!JSON.stringify(staffFixture.writes).includes("a-secure-password"));
});

test("initial passwords only activate pending, active staff within the admin company", async () => {
  const id = "00000000-0000-4000-8000-000000000002";
  const companyId = "00000000-0000-4000-8000-000000000003";
  const fields = { staff_id: id, company_id: companyId, password: "secure-password-123" };
  function fixture({ actorRole = "company_admin", staff = { id, company_id: companyId, role: "cashier", full_name: "New staff", active: true }, pending = true, deleted = false, invited = false } = {}) {
    const calls = []; const writes = [];
    const actor = { id: "00000000-0000-4000-8000-000000000001", company_id: companyId, role: actorRole, full_name: "Boss" };
    const admin = { auth: { admin: {
      async getUserById(id) { calls.push(["get", id]); return { data: { user: { app_metadata: { password_setup_pending: pending, provider: "email" }, ...(invited ? { invited_at: "2026-12-20T00:00:00Z", email_confirmed_at: null, last_sign_in_at: null } : {}) } }, error: null }; },
      async updateUserById(...args) { calls.push(["update", ...args]); return { error: null }; },
    } }, from(table) { const filters = {}; const query = {
      select() { return query; }, eq(k,v) { filters[k]=v; return query; },
      async maybeSingle() { return { data: staff && filters.id === staff.id && filters.company_id === staff.company_id ? staff : null, error: null }; },
      insert(row) { writes.push({ table, row }); return Promise.resolve({ error: null }); },
    }; return query; } };
    const actions = loadSource("src/app/actions.ts", {
      "next/cache": { revalidatePath() {} }, "next/navigation": navigation,
      "@/lib/auth": { async requireActor(roles) { if (!roles.includes(actor.role)) throw new Error("forbidden"); return { actor, supabase: {} }; } },
      "@/lib/supabase/admin": { createAdminClient: () => admin },
      "@/lib/account-deletion": { getDeletionState: async () => ({ staff: deleted ? [{ id, completed: false }] : [], companies: [] }) },
      "@/lib/app-url.mjs": {}, "@/lib/validation": validation, "@/lib/format": {}, "@/lib/cashier-allocations": {}, "@/lib/money.mjs": {}, "@/lib/admin-transfer-filter.mjs": {},
    });
    return { actions, calls, writes };
  }
  const good = fixture();
  await assert.rejects(good.actions.setInitialStaffPassword(formData(fields)), redirectsTo("/dashboard/team?tab=members&success="));
  assert.deepEqual(good.calls, [["get", id], ["update", id, { password: fields.password, email_confirm: true, app_metadata: { password_setup_pending: false, provider: "email" } }]]);
  assert.equal(good.writes[0].row.action, "staff.initial_password_set");
  assert.ok(!JSON.stringify(good.writes).includes(fields.password));
  for (const options of [{ actorRole: "cashier" }, { staff: null }, { staff: { id, company_id: "company-b", role: "cashier", active: true } }, { staff: { id, company_id: companyId, role: "cashier", active: false } }, { pending: false }, { deleted: true }]) {
    const bad = fixture(options);
    await assert.rejects(bad.actions.setInitialStaffPassword(formData(fields)), redirectsTo("/dashboard/team?tab=members&error="));
    assert.ok(!bad.calls.some(call => call[0] === "update"));
  }
  const platform = fixture({ actorRole: "platform_admin", staff: { id, company_id: companyId, role: "company_admin", full_name: "Admin", active: true } });
  await assert.rejects(platform.actions.setInitialStaffPassword(formData({ ...fields, return_to: "/dashboard?tab=companies" })), redirectsTo("/dashboard?tab=companies&success="));
  assert.ok(platform.calls.some(call => call[0] === "update"));
  const previousInvite = fixture({ actorRole: "platform_admin", pending: false, invited: true, staff: { id, company_id: companyId, role: "company_admin", full_name: "Admin", active: true } });
  await assert.rejects(previousInvite.actions.setInitialStaffPassword(formData({ ...fields, return_to: "/dashboard?tab=companies" })), redirectsTo("/dashboard?tab=companies&success="));
  assert.ok(previousInvite.calls.some(call => call[0] === "update"));
  const platformCashier = fixture({ actorRole: "platform_admin" });
  await assert.rejects(platformCashier.actions.setInitialStaffPassword(formData(fields)), redirectsTo("/dashboard/team?tab=members&error="));
  assert.ok(!platformCashier.calls.some(call => call[0] === "update"));
  const badPassword = fixture();
  await assert.rejects(badPassword.actions.setInitialStaffPassword(formData({ ...fields, password: "short" })), redirectsTo("/dashboard/team?tab=members&error="));
  assert.equal(badPassword.calls.length, 0);
});

test("invalid staff passwords are rejected before any account is created", async () => {
  for (const password of ["short", " ".repeat(12), "x".repeat(201)]) {
    const fixture = actionFixture();
    await assert.rejects(fixture.actions.inviteStaff(formData({ email: "staff@example.com", full_name: "Staff", role: "cashier", password })), redirectsTo("/dashboard/team?tab=invite&error="));
    assert.equal(fixture.calls.length + fixture.writes.length, 0);
  }
});

test("creating a company without dates or password leaves a pending admin and sends no invitation", async () => {
  const fixture = actionFixture(productionEnv, "platform_admin");
  await assert.rejects(fixture.actions.createCompany(formData({ name: "Company", contact_email: "contact@example.com", admin_email: "admin@example.com", admin_name: "Admin" })), redirectsTo("/dashboard?success="));
  assert.deepEqual(fixture.calls, [["createUser", { email: "admin@example.com", email_confirm: false, app_metadata: { password_setup_pending: true } }]]);
  const company = fixture.writes.find(item => item.table === "companies").row;
  assert.equal(company.subscription_status, "active");
  assert.equal(company.subscription_starts_on, null);
  assert.equal(company.subscription_ends_on, null);
  assert.equal(fixture.writes.find(item => item.table === "subscription_events").row.new_ends_on, null);
  const profile = fixture.writes.find(item => item.table === "profiles").row;
  assert.equal(profile.company_id, "new-company-id");
  assert.equal(profile.role, "company_admin");
});

test("a short first-admin password is rejected before the company is created", async () => {
  const fixture = actionFixture(productionEnv, "platform_admin");
  await assert.rejects(fixture.actions.createCompany(formData({ name: "Company", contact_email: "contact@example.com", admin_email: "admin@example.com", admin_name: "Admin", admin_password: "short" })), redirectsTo("/dashboard?error="));
  assert.equal(fixture.calls.length + fixture.writes.length, 0);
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
    "next/cache": { revalidatePath() {} },
    "@/lib/auth": {},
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

const activeStaff = { id: "test-user", company_id: "existing-company", full_name: "Existing staff", email: "staff@example.com", role: "company_admin", active: true };

function accessFixture({ profile = activeStaff, profileError = null, claims = { sub: activeStaff.id }, authError = null } = {}) {
  const calls = [];
  const client = {
    auth: { async getClaims() { calls.push(["claims"]); return { data: { claims }, error: authError }; } },
    from(table) {
      calls.push(["table", table]);
      return { select() { return { eq(column, value) {
        calls.push(["filter", column, value]);
        return { maybeSingle: async () => ({ data: profile, error: profileError }) };
      } }; } };
    },
  };
  const access = loadSource("src/lib/auth.ts", {
    "next/navigation": navigation,
    "@/lib/supabase/server": { createClient: async () => client },
  });
  return { access, client, calls };
}

test("dashboard access distinguishes missing sessions, missing staff, inactive staff, and failed profile reads", async () => {
  const failures = [
    [{ claims: null }, /session could not be verified/],
    [{ authError: new Error("invalid token") }, /session could not be verified/],
    [{ profile: null }, /no staff profile/],
    [{ profile: { ...activeStaff, active: false } }, /account is inactive/],
    [{ profileError: { code: "42501", message: "private database detail" } }, /couldn’t load your staff profile/],
  ];
  for (const [options, expected] of failures) {
    const fixture = accessFixture(options);
    const result = await fixture.access.getActor();
    assert.equal(result.actor, null);
    assert.match(result.accessError, expected);
    assert.ok(!result.accessError.includes("private database detail"));
    await assert.rejects(fixture.access.requireActor(), error => error instanceof Redirect && expected.test(new URL(error.destination, production).searchParams.get("error")));
    if (options.claims === null || options.authError) assert.ok(!fixture.calls.some(([kind]) => kind === "table"));
  }
});

test("active staff keep their company/role and existing role restrictions remain enforced", async () => {
  for (const role of ["platform_admin", "company_admin", "confirmer", "cashier"]) {
    const profile = { ...activeStaff, role, company_id: role === "platform_admin" ? null : activeStaff.company_id };
    const fixture = accessFixture({ profile });
    const result = await fixture.access.requireActor([role]);
    assert.deepEqual(result.actor, profile);
    assert.deepEqual(fixture.calls.find(([kind]) => kind === "filter"), ["filter", "id", activeStaff.id]);
    await assert.rejects(fixture.access.requireActor([role === "cashier" ? "company_admin" : "cashier"]), /not available to your role/);
  }
});

function signInFixture(options = {}) {
  const fixture = accessFixture(options);
  const events = [];
  fixture.client.auth.signInWithPassword = async credentials => {
    events.push(["signIn", credentials]);
    return { error: options.signInError ?? null };
  };
  fixture.client.rpc = async name => { events.push(["rpc", name]); return { error: null }; };
  fixture.client.auth.signOut = async () => { events.push(["signOut"]); return { error: null }; };
  const actions = loadSource("src/app/auth-actions.ts", {
    "next/navigation": navigation,
    "next/cache": { revalidatePath: (...args) => events.push(["revalidate", ...args]) },
    "@/lib/auth": fixture.access,
    "@/lib/validation": validation,
    "@/lib/app-url.mjs": { getAuthRedirectUrl: () => getAuthRedirectUrl(productionEnv) },
    "@/lib/supabase/server": { createClient: async () => fixture.client },
  });
  return { ...fixture, actions, events };
}

test("successful staff login verifies the profile and invalidates cached auth routes before the dashboard", async () => {
  const fixture = signInFixture();
  await assert.rejects(fixture.actions.signIn(formData({ email: "Staff@example.com", password: "test-only-password" })), redirectsTo("/dashboard"));
  assert.deepEqual(fixture.events, [["signIn", { email: "staff@example.com", password: "test-only-password" }], ["rpc", "touch_profile"], ["revalidate", "/", "layout"]]);
  assert.ok(fixture.calls.some(([kind]) => kind === "filter"));
});

test("valid passwords without dashboard access produce a specific login error instead of a redirect loop", async () => {
  for (const [options, expected] of [[{ profile: null }, /no staff profile/], [{ profile: { ...activeStaff, active: false } }, /inactive/], [{ profileError: { code: "42501" } }, /couldn’t load/], [{ claims: null }, /session could not be verified/]]) {
    const fixture = signInFixture(options);
    await assert.rejects(fixture.actions.signIn(formData({ email: "staff@example.com", password: "test-only-password" })), error => error instanceof Redirect && error.destination.startsWith("/login?error=") && expected.test(new URL(error.destination, production).searchParams.get("error")));
    assert.ok(!fixture.events.some(([kind]) => kind === "rpc" || kind === "revalidate"));
  }
});

test("invalid credentials remain a visible sign-in error and do not reach profile reads", async () => {
  const fixture = signInFixture({ signInError: { code: "invalid_credentials", message: "Invalid login credentials" } });
  await assert.rejects(fixture.actions.signIn(formData({ email: "staff@example.com", password: "test-only-password" })), error => error instanceof Redirect && /email or password is incorrect/.test(new URL(error.destination, production).searchParams.get("error")));
  assert.equal(fixture.calls.length, 0);
  assert.equal(fixture.events.length, 1);
});

test("sign out clears cached authentication routes", async () => {
  const fixture = signInFixture();
  await assert.rejects(fixture.actions.signOut(), redirectsTo("/login"));
  assert.deepEqual(fixture.events, [["signOut"], ["revalidate", "/", "layout"]]);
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

test("funding amounts must be strictly positive before the database write", () => {
  for (const value of ["0", "0.0", "0.00", "-1", "1.001"]) {
    assert.throws(() => validation.amount(value), /greater than zero/);
  }
  assert.equal(validation.amount("0.01"), "0.01");
  assert.equal(validation.amount("100.00"), "100.00");
  assert.equal(validation.amount("0.00", true), "0.00", "zero remains valid for closing balances");
});

test("allocation feedback distinguishes a saved transfer from an uncertain request", async () => {
  const request="00000000-0000-4000-8000-000000000001";
  const form=formData({ request_id: request, device_shift_assignment_id:"00000000-0000-4000-8000-000000000002", balance_type_id:"00000000-0000-4000-8000-000000000003", business_date:"2026-12-19", sent_local:"2026-12-19T12:00", amount:"5.00", recipient_before:"10.00", recipient_after:"15.00", reference:"", notes:"", return_to:"/dashboard?tab=allocate" });
  function setup(rpcError, refreshFails) {
    const calls=[];
    const actions=loadSource("src/app/actions.ts", {
      "next/cache": { revalidatePath() { if(refreshFails) throw new Error("refresh failed"); } },
      "next/navigation": navigation,
      "@/lib/auth": { async requireActor() { return { supabase: { async rpc(name, payload) { calls.push({name,payload}); return {error:rpcError}; } } }; } },
      "@/lib/supabase/admin": {}, "@/lib/account-deletion": {}, "@/lib/app-url.mjs": {},
      "@/lib/validation": validation, "@/lib/format": {}, "@/lib/cashier-allocations": {},
      "@/lib/money.mjs": {}, "@/lib/admin-transfer-filter.mjs": {},
    });
    return {actions,calls};
  }
  const saved=setup(null,true);
  await assert.rejects(saved.actions.recordAllocation(form), error => {
    const url=new URL(error.destination,production);
    return error instanceof Redirect && url.searchParams.get("allocation_saved")===request && url.searchParams.get("success")==="Transfer saved successfully.";
  });
  assert.equal(saved.calls.length,1);
  assert.equal(saved.calls[0].payload.p_request,request);
  const uncertain=setup({message:"fetch failed"},false);
  await assert.rejects(uncertain.actions.recordAllocation(form), error => {
    const url=new URL(error.destination,production);
    return error instanceof Redirect && /may have been saved/.test(url.searchParams.get("error")) && !url.searchParams.has("allocation_saved");
  });
  const rejected=setup({message:"Insufficient available balance for this business date"},false);
  await assert.rejects(rejected.actions.recordAllocation(form), error => {
    const url=new URL(error.destination,production);
    return error instanceof Redirect && /exceeds the available balance/.test(url.searchParams.get("error")) && !url.searchParams.has("allocation_saved");
  });
});
