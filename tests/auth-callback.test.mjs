import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserClient, createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { completeAuthCallback } from "../src/lib/auth-callback.mjs";
import { getAuthRedirectUrl } from "../src/lib/app-url.mjs";

const callback = "https://edollar-group.netlify.app/auth/confirm";

function fakeAuth(overrides = {}) {
  const calls = [];
  const auth = Object.fromEntries(["verifyOtp", "exchangeCodeForSession", "setSession", "getUser"].map(method => [method, async (...args) => {
    calls.push([method, ...args]);
    return method === "getUser" ? { data: { user: { id: "test-user" } }, error: null } : { data: {}, error: null };
  }]));
  return { auth: { ...auth, ...overrides }, calls };
}

test("invite and recovery token hashes require a verified user and lead to password setup", async () => {
  for (const type of ["invite", "recovery"]) {
    const { auth, calls } = fakeAuth();
    assert.equal(await completeAuthCallback(auth, `${callback}?token_hash=test-token&type=${type}`), "/set-password");
    assert.deepEqual(calls, [["verifyOtp", { token_hash: "test-token", type }], ["getUser"]]);
  }
});

test("email confirmations and magic links go to the dashboard and ignore external next URLs", async () => {
  for (const type of ["email", "signup", "magiclink", "email_change"]) {
    assert.equal(await completeAuthCallback(fakeAuth().auth, `${callback}?token_hash=test-token&type=${type}&next=https://attacker.example`), "/dashboard");
  }
});

test("PKCE recovery retains its flow identifier and goes to password setup", async () => {
  const { auth, calls } = fakeAuth({ exchangeCodeForSession: async (code, options) => {
    calls.push(["exchangeCodeForSession", code, options]);
    return { data: { redirectType: "recovery" }, error: null };
  } });
  assert.equal(await completeAuthCallback(auth, `${callback}?code=one-time-code&sb_flow_id=flow-id`), "/set-password");
  assert.deepEqual(calls[0], ["exchangeCodeForSession", "one-time-code", { flowId: "flow-id" }]);
  assert.equal(await completeAuthCallback(fakeAuth().auth, `${callback}?code=email-confirmation-code`), "/dashboard");
});

test("default Supabase invitation and recovery fragments establish the session", async () => {
  for (const type of ["invite", "recovery", "signup"]) {
    const { auth, calls } = fakeAuth();
    const destination = await completeAuthCallback(auth, `${callback}#access_token=test-access&refresh_token=test-refresh&type=${type}`);
    assert.equal(destination, type === "signup" ? "/dashboard" : "/set-password");
    assert.deepEqual(calls[0], ["setSession", { access_token: "test-access", refresh_token: "test-refresh" }]);
  }
});

test("expired, malformed, and failed callbacks never authorize a destination", async () => {
  for (const suffix of ["", "?token_hash=test-token&type=sms", "?token_hash=test-token", "#access_token=test-access", "?error=access_denied&token_hash=test-token&type=invite", "#error_code=otp_expired"]) {
    const { auth, calls } = fakeAuth();
    await assert.rejects(completeAuthCallback(auth, callback + suffix));
    assert.equal(calls.length, 0);
  }
  await assert.rejects(completeAuthCallback(fakeAuth({ verifyOtp: async () => ({ error: new Error("expired") }) }).auth, `${callback}?token_hash=expired&type=invite`), /expired/);
  await assert.rejects(completeAuthCallback(fakeAuth({ getUser: async () => ({ data: { user: null }, error: null }) }).auth, `${callback}?token_hash=test&type=recovery`), /verified user/);
  await assert.rejects(completeAuthCallback(fakeAuth({ getUser: async () => ({ data: { user: null }, error: new Error("revoked") }) }).auth, `${callback}?code=test`), /revoked/);
});

function sdkFixture() {
  const requests = [];
  const jar = new Map();
  const user = { id: "11111111-1111-4111-8111-111111111111", email: "test@example.com", app_metadata: { provider: "email" }, user_metadata: { preserved: "invitation-metadata" }, aud: "authenticated", created_at: "2026-12-01T00:00:00Z" };
  const cookies = {
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    setAll: items => items.forEach(({ name, value }) => value ? jar.set(name, value) : jar.delete(name)),
  };
  const fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ url, body, method: options.method });
    let data;
    if (url.pathname === "/auth/v1/invite" || url.pathname === "/auth/v1/user") data = user;
    else if (url.pathname === "/auth/v1/recover") data = {};
    else if (["/auth/v1/verify", "/auth/v1/token"].includes(url.pathname)) data = {
      access_token: "test-access-token", refresh_token: "test-refresh-token", token_type: "bearer", expires_in: 3600, user,
    };
    else throw new Error(`Unexpected auth request: ${url.pathname}`);
    return new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const options = { cookies, global: { fetch }, auth: { autoRefreshToken: false } };
  return { requests, jar, user, cookies, fetch, options };
}

test("real Supabase SDK sends invitation and recovery redirect_to to production", async () => {
  const fixture = sdkFixture();
  const redirectTo = getAuthRedirectUrl({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: "https://edollar-group.netlify.app" });
  const admin = createClient("https://supabase.test", "test-service-key", { global: { fetch: fixture.fetch }, auth: { autoRefreshToken: false, persistSession: false } });
  assert.equal((await admin.auth.admin.inviteUserByEmail("test@example.com", { redirectTo, data: { preserved: "invitation-metadata" } })).error, null);
  const server = createServerClient("https://supabase.test", "test-public-key", fixture.options);
  assert.equal((await server.auth.resetPasswordForEmail("test@example.com", { redirectTo })).error, null);
  for (const request of fixture.requests) assert.equal(request.url.searchParams.get("redirect_to"), callback);
  assert.equal(fixture.requests[0].body.data.preserved, "invitation-metadata");
  assert.ok(fixture.requests[1].body.code_challenge, "PKCE protection remains enabled for recovery");
});

test("verified invitation and recovery sessions persist in cookies for the server password page", async () => {
  for (const type of ["invite", "recovery"]) {
    const fixture = sdkFixture();
    const browser = createBrowserClient("https://supabase.test", "test-public-key", { ...fixture.options, isSingleton: false });
    assert.equal(await completeAuthCallback(browser.auth, `${callback}?token_hash=test-token&type=${type}`), "/set-password");
    assert.ok(fixture.jar.size > 0, "callback must persist the session for server components");
    const server = createServerClient("https://supabase.test", "test-public-key", fixture.options);
    const { data, error } = await server.auth.getUser();
    assert.equal(error, null);
    assert.equal(data.user.id, fixture.user.id);
    assert.deepEqual(data.user.user_metadata, { preserved: "invitation-metadata" });
  }
});

test("default PKCE recovery exchanges the matching verifier and retains recovery intent", async () => {
  const fixture = sdkFixture();
  const server = createServerClient("https://supabase.test", "test-public-key", fixture.options);
  assert.equal((await server.auth.resetPasswordForEmail("test@example.com", { redirectTo: callback })).error, null);
  const browser = createBrowserClient("https://supabase.test", "test-public-key", { ...fixture.options, isSingleton: false });
  assert.equal(await completeAuthCallback(browser.auth, `${callback}?code=test-auth-code`), "/set-password");
  const exchange = fixture.requests.find(request => request.url.pathname === "/auth/v1/token");
  assert.equal(exchange.url.searchParams.get("grant_type"), "pkce");
  assert.equal(exchange.body.auth_code, "test-auth-code");
  assert.ok(exchange.body.code_verifier, "PKCE verifier must be retained across server and browser clients");
});
