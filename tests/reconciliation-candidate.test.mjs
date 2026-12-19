import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { buildCandidate } from "../scripts/build-reconciliation-candidate.mjs";

test("the exact candidate is atomic, detects collisions, and preserves records", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create schema storage; create table storage.buckets(id text primary key,name text not null,
        public boolean,file_size_limit integer,allowed_mime_types text[]);
      create role authenticated; create role anon; grant usage on schema auth to authenticated;`);
    const migrationDir = new URL("../supabase/migrations/", import.meta.url);
    const files = (await readdir(migrationDir)).filter(name => name.endsWith(".sql") &&
      name <= "202612160012_submit_device_shift.sql" &&
      !name.includes("service_role_grants") && !name.includes("backfill_activity")).sort();
    for (const name of files) {
      const sql = (await readFile(new URL(name, migrationDir), "utf8"))
        .replace("create extension if not exists pgcrypto;", "");
      await db.exec(sql);
    }

    const company = "10000000-0000-4000-8000-000000000001";
    const admin = "00000000-0000-4000-8000-000000000002";
    const confirmer = "00000000-0000-4000-8000-000000000004";
    const balanceType = "20000000-0000-4000-8000-000000000001";
    const funding = "30000000-0000-4000-8000-000000000001";
    await db.exec(`insert into public.companies(id,name,contact_email,subscription_status,subscription_starts_on,subscription_ends_on)
      values ('${company}','Candidate test','candidate@example.test','active','2026-01-01','2027-12-31');
      insert into auth.users(id) values ('${admin}'),('${confirmer}');
      insert into public.profiles(id,company_id,full_name,email,role) values
        ('${admin}','${company}','Admin','admin@example.test','company_admin'),
        ('${confirmer}','${company}','Confirmer','confirmer@example.test','confirmer');
      insert into public.balance_types(id,company_id,name) values ('${balanceType}','${company}','Naira');
      insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by)
        values ('${funding}','${company}','${confirmer}','${balanceType}','2026-12-20',1,'${admin}');`);
    const snapshot = async () => (await db.query(`select row_to_json(c) as company,
      (select row_to_json(f) from public.fundings f where f.id='${funding}') as funding,
      pg_catalog.pg_get_functiondef('public.review_device_shift(uuid,text)'::regprocedure) as old_review,
      pg_catalog.pg_get_functiondef('public.submit_device_shift(uuid,jsonb,text)'::regprocedure) as old_submit
      from public.companies c where id='${company}'`)).rows[0];
    const before = await snapshot();
    const candidate = await readFile(new URL("../supabase/reconciliation_candidate.sql", import.meta.url), "utf8");
    assert.equal(candidate, await buildCandidate(), "candidate must match the reviewed source migrations");

    // Exercise failure after all DDL has run, immediately before the only COMMIT.
    assert.match(candidate, /\ncommit;\n$/);
    const failing = candidate.replace(/\ncommit;\n$/, "\nselect 1/0;\ncommit;\n");
    await assert.rejects(db.exec(failing), /division by zero/);
    await db.exec("rollback");
    assert.deepEqual(await snapshot(), before);
    assert.equal((await db.query(`select to_regclass('public.reconciliation_exclusion_events') as object`)).rows[0].object, null);
    assert.equal((await db.query(`select to_regprocedure('public.admin_confirmer_balances(date)') as object`)).rows[0].object, null);

    // A partly installed function blocks the complete transaction before writes.
    await db.exec(`create function public.shift_review_capability_v3() returns boolean language sql as $$ select false $$`);
    await assert.rejects(db.exec(candidate), /Candidate collision: function public.shift_review_capability_v3/);
    await db.exec("rollback");
    assert.deepEqual(await snapshot(), before);
    assert.equal((await db.query(`select to_regclass('public.reconciliation_exclusion_events') as object`)).rows[0].object, null);
    await db.exec("drop function public.shift_review_capability_v3()");

    await db.exec(candidate);
    assert.deepEqual((await db.query(`select row_to_json(c) as company from public.companies c where id='${company}'`)).rows[0].company, before.company);
    assert.deepEqual((await db.query(`select row_to_json(f) as funding from public.fundings f where id='${funding}'`)).rows[0].funding, before.funding);
    for (const signature of ["public.admin_confirmer_balances(date)", "public.reconciliation_confirmer_balances(date)",
      "public.set_reconciliation_exclusion(text,uuid,boolean,text)", "public.shift_review_capability_v3()",
      "public.review_device_shift_v2(uuid,text,jsonb,boolean)"]) {
      assert.equal((await db.query("select to_regprocedure($1) is not null as exists", [signature])).rows[0].exists, true, signature);
    }
    assert.equal((await db.query(`select count(*)::int as n from public.reconciliation_exclusion_events`)).rows[0].n, 0);
    await assert.rejects(db.exec(candidate), /Candidate collision/);
    await db.exec("rollback");
  } finally {
    await db.close();
  }
});
