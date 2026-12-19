import test from "node:test";
import assert from "node:assert/strict";
import { getAppUrl, getAuthRedirectUrl } from "../src/lib/app-url.mjs";

const production = "https://edollar-group.netlify.app";

test("production email redirects use the configured origin and existing callback", () => {
  assert.equal(getAuthRedirectUrl({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: `${production}/` }), `${production}/auth/confirm`);
  assert.equal(getAppUrl({ NODE_ENV: "production", APP_URL: ` ${production} `, NEXT_PUBLIC_APP_URL: "http://localhost:3000" }), production);
});

test("deployed authentication fails closed on loopback, insecure, and missing configuration", () => {
  for (const deployment of [{ NODE_ENV: "production" }, { NETLIFY: "true" }, { CONTEXT: "production" }, { CONTEXT: "deploy-preview" }]) {
    for (const origin of ["http://localhost:3000", "https://localhost", "https://localhost.", "https://app.localhost", "https://127.0.0.1", "https://127.1", "https://[::1]", "https://[::]", "https://[::ffff:127.0.0.1]", "https://0.0.0.0", "http://edollar-group.netlify.app"]) {
      assert.throws(() => getAuthRedirectUrl({ ...deployment, NEXT_PUBLIC_APP_URL: origin }), undefined, origin);
    }
    assert.throws(() => getAuthRedirectUrl(deployment), /Set APP_URL/);
  }
});

test("URL configuration rejects credentials, paths, queries, fragments, and non-HTTP schemes", () => {
  for (const origin of ["invalid", "//example.com", "javascript:alert(1)", "file:///tmp", "https://user:password@example.com", `${production}/auth/confirm`, `${production}?next=/login`, `${production}#fragment`, "http://example.com"]) {
    assert.throws(() => getAppUrl({ APP_URL: origin, NODE_ENV: "development" }), undefined, origin);
  }
});

test("local development has an explicit, separate origin and no implicit fallback", () => {
  assert.equal(getAuthRedirectUrl({ NODE_ENV: "development", NEXT_PUBLIC_APP_URL: "http://localhost:3000" }), "http://localhost:3000/auth/confirm");
  assert.equal(getAuthRedirectUrl({ CONTEXT: "dev", APP_URL: "http://127.0.0.1:3001" }), "http://127.0.0.1:3001/auth/confirm");
  assert.throws(() => getAuthRedirectUrl({ NODE_ENV: "development" }), /Set APP_URL/);
});
