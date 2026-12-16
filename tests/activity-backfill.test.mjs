import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migration = (name) =>
  readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), "utf8");

test("backfills reports and corrections made before activity triggers existed", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      create role authenticated;
      create role anon;
      grant usage on schema auth to authenticated;
    `);
    await db.exec((await migration("202612140001_initial.sql")).replace("create extension if not exists pgcrypto;", ""));

    const cashier = "00000000-0000-4000-8000-000000000005";
    const company = "10000000-0000-4000-8000-000000000001";
    const type = "20000000-0000-4000-8000-000000000001";
    const report = "30000000-0000-4000-8000-000000000001";
    const line = "40000000-0000-4000-8000-000000000001";
    await db.exec(`
      insert into auth.users(id) values ('${cashier}');
      insert into public.companies(id,name,contact_email) values ('${company}','Test Company','test@example.test');
      insert into public.profiles(id,company_id,full_name,email,role)
        values ('${cashier}','${company}','Test Cashier','cashier@example.test','cashier');
      insert into public.balance_types(id,company_id,name) values ('${type}','${company}','Voda');
      insert into public.daily_reports(id,company_id,cashier_id,business_date,period,notes)
        values ('${report}','${company}','${cashier}','2026-12-15','morning','TEST ONLY');
      insert into public.report_lines(id,company_id,report_id,balance_type_id,amount)
        values ('${line}','${company}','${report}','${type}',100);
      select set_config('request.jwt.claim.sub','${cashier}',false);
      insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id)
        values ('${company}','report_line','${line}',100,105,'Corrected test amount','${cashier}');
    `);
    await db.exec(await migration("202612150002_activity_history.sql"));
    const backfill = await migration("202612150005_backfill_activity.sql");
    await db.exec(backfill);
    await db.exec(backfill);

    const { rows } = await db.query(`
      select action, affected_actor_id, details
      from public.audit_events order by action
    `);
    assert.deepEqual(rows.map((row) => row.action), [
      "record.corrected", "report.line.recorded", "report.submitted",
    ]);
    assert.equal(rows[0].affected_actor_id, cashier);
    assert.equal(rows[0].details.before, "100.00");
    assert.equal(rows[0].details.after, "105.00");
    assert.equal(rows[0].details.actor_name, "Test Cashier");
    assert.equal(rows[2].details.notes, "TEST ONLY");
    await db.exec("set role authenticated");
    const visible = await db.query("select action from public.audit_events order by action");
    assert.equal(visible.rows.length, 3, "the cashier can inspect the reconstructed history");
  } finally {
    await db.close();
  }
});
