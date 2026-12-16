import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("service role can create app identities while clients cannot", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create role authenticated;
      create role anon;
      create role service_role bypassrls;
      grant usage on schema auth to authenticated;
    `);
    const initial = await readFile(
      new URL("../supabase/migrations/202612140001_initial.sql", import.meta.url),
      "utf8",
    );
    const grants = await readFile(
      new URL(
        "../supabase/migrations/202612150001_service_role_grants.sql",
        import.meta.url,
      ),
      "utf8",
    );
    await db.exec(initial.replace("create extension if not exists pgcrypto;", ""));
    await db.exec(grants);

    const id = "00000000-0000-4000-8000-000000000100";
    await db.exec(`insert into auth.users(id) values ('${id}')`);
    await db.exec("set role service_role");
    await db.exec(`
      insert into public.profiles(id, company_id, full_name, email, role)
      values ('${id}', null, 'Platform Owner', 'owner@example.test', 'platform_admin');
    `);
    await db.exec("reset role");
    const { rows } = await db.query(
      "select id from public.profiles where id = $1",
      [id],
    );
    assert.equal(rows.length, 1);
    const { rows: privileges } = await db.query(`
      select
        has_table_privilege('service_role', 'public.companies', 'INSERT') as company_insert,
        has_table_privilege('service_role', 'public.profiles', 'UPDATE') as profile_update,
        has_table_privilege('service_role', 'public.subscription_events', 'INSERT') as subscription_insert,
        has_table_privilege('service_role', 'public.balance_types', 'INSERT') as type_insert,
        has_table_privilege('service_role', 'public.audit_events', 'INSERT') as audit_insert,
        has_table_privilege('authenticated', 'public.profiles', 'INSERT') as client_profile_insert
    `);
    assert.deepEqual(privileges[0], {
      company_insert: true,
      profile_update: true,
      subscription_insert: true,
      type_insert: true,
      audit_insert: true,
      client_profile_insert: false,
    });
  } finally {
    await db.close();
  }
});
