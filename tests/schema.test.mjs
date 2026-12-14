import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("migration installs and isolates financial records by role and company", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      `create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; create role authenticated; create role anon; grant usage on schema auth to authenticated;`,
    );
    const sql = (
      await readFile(
        new URL(
          "../supabase/migrations/202612140001_initial.sql",
          import.meta.url,
        ),
        "utf8",
      )
    ).replace("create extension if not exists pgcrypto;", "");
    await db.exec(sql);
    const ids = {
      platform: "00000000-0000-4000-8000-000000000001",
      adminA: "00000000-0000-4000-8000-000000000002",
      adminB: "00000000-0000-4000-8000-000000000003",
      confirmerA: "00000000-0000-4000-8000-000000000004",
      confirmerB: "00000000-0000-4000-8000-000000000007",
      cashierA: "00000000-0000-4000-8000-000000000005",
      cashierA2: "00000000-0000-4000-8000-000000000006",
    };
    const companyA = "10000000-0000-4000-8000-000000000001",
      companyB = "10000000-0000-4000-8000-000000000002",
      typeA = "20000000-0000-4000-8000-000000000001",
      typeB = "20000000-0000-4000-8000-000000000002",
      fundingA = "30000000-0000-4000-8000-000000000001",
      fundingB = "30000000-0000-4000-8000-000000000002",
      allocationA = "40000000-0000-4000-8000-000000000001";
    await db.exec(
      `insert into auth.users(id) values ${Object.values(ids)
        .map((id) => `('${id}')`)
        .join(",")};`,
    );
    await db.exec(
      `insert into public.companies(id,name,contact_email,subscription_status,subscription_starts_on,subscription_ends_on) values ('${companyA}','Alpha Test','a@example.test','active','2026-01-01','2027-12-31'),('${companyB}','Beta Test','b@example.test','active','2026-01-01','2027-12-31');`,
    );
    await db.exec(
      `insert into public.profiles(id,company_id,full_name,email,role) values ('${ids.platform}',null,'Platform Admin','p@example.test','platform_admin'),('${ids.adminA}','${companyA}','Admin Alpha','aa@example.test','company_admin'),('${ids.adminB}','${companyB}','Admin Beta','ab@example.test','company_admin'),('${ids.confirmerA}','${companyA}','Confirmer Alpha','ca@example.test','confirmer'),('${ids.confirmerB}','${companyB}','Confirmer Beta','cb@example.test','confirmer'),('${ids.cashierA}','${companyA}','Cashier Alpha','xa@example.test','cashier'),('${ids.cashierA2}','${companyA}','Cashier Two','xb@example.test','cashier');`,
    );
    await db.exec(
      `insert into public.balance_types(id,company_id,name) values ('${typeA}','${companyA}','Naira'),('${typeB}','${companyB}','Naira');`,
    );
    await db.exec(
      `insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('${fundingA}','${companyA}','${ids.confirmerA}','${typeA}','2026-12-14',100.00,'${ids.adminA}'),('${fundingB}','${companyB}','${ids.confirmerB}','${typeB}','2026-12-14',50.00,'${ids.adminB}');`,
    );
    async function as(id, query) {
      await db.exec(
        `set role authenticated; set request.jwt.claim.sub='${id}';`,
      );
      try {
        return await db.query(query);
      } finally {
        await db.exec("reset role; reset request.jwt.claim.sub;");
      }
    }
    assert.equal(
      (await as(ids.platform, "select id from public.fundings_app")).rows
        .length,
      0,
    );
    assert.equal(
      (await as(ids.adminA, "select id from public.fundings_app")).rows.length,
      1,
    );
    assert.equal(
      (await as(ids.adminB, "select id from public.fundings_app")).rows.length,
      1,
    );
    assert.equal(
      (await as(ids.cashierA, "select id from public.fundings_app")).rows
        .length,
      0,
    );
    assert.equal(
      (await as(ids.confirmerA, "select id from public.fundings_app")).rows
        .length,
      1,
    );
    assert.equal(
      (
        await as(
          ids.adminA,
          `select amount from public.fundings_app where id='${fundingA}'`,
        )
      ).rows[0].amount,
      "100.00",
    );
    await assert.rejects(
      as(
        ids.adminA,
        `insert into public.fundings(company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('${companyB}','${ids.confirmerB}','${typeB}','2026-12-14',1,'${ids.adminA}')`,
      ),
    );
    await assert.rejects(
      as(
        ids.adminA,
        `update public.fundings set amount=200 where id='${fundingA}'`,
      ),
    );
    assert.equal(
      (
        await as(
          ids.adminA,
          `select amount from public.fundings_app where id='${fundingA}'`,
        )
      ).rows[0].amount,
      "100.00",
    );
    await as(
      ids.confirmerA,
      `insert into public.receipts(company_id,funding_id,balance_type_id,business_date,amount,created_by) values ('${companyA}','${fundingA}','${typeA}','2026-12-14',90,'${ids.confirmerA}')`,
    );
    await as(
      ids.confirmerA,
      `insert into public.allocations(id,company_id,cashier_id,balance_type_id,business_date,amount,created_by) values ('${allocationA}','${companyA}','${ids.cashierA}','${typeA}','2026-12-14',20,'${ids.confirmerA}')`,
    );
    assert.equal(
      (await as(ids.cashierA, "select id from public.allocations_app")).rows
        .length,
      1,
    );
    assert.equal(
      (await as(ids.cashierA2, "select id from public.allocations_app")).rows
        .length,
      0,
    );
    assert.equal(
      (await as(ids.platform, "select id from public.allocations_app")).rows
        .length,
      0,
    );
    assert.equal(
      (await as(ids.cashierA, "select id from public.acknowledgements")).rows
        .length,
      0,
    );
    await as(
      ids.cashierA,
      `insert into public.acknowledgements(company_id,allocation_id,cashier_id,status,note) values ('${companyA}','${allocationA}','${ids.cashierA}','difference','Fictitious short receipt')`,
    );
    assert.equal(
      (await as(ids.adminA, "select status from public.acknowledgements"))
        .rows[0].status,
      "difference",
    );
    const report = (
      await as(
        ids.cashierA,
        `select public.submit_daily_report('2026-12-14','morning','Test','[{"balance_type_id":"${typeA}","amount":"20.00"}]'::jsonb)`,
      )
    ).rows[0].submit_daily_report;
    assert.equal(
      (
        await as(
          ids.cashierA2,
          `select id from public.daily_reports where id='${report}'`,
        )
      ).rows.length,
      0,
    );
    assert.equal(
      (
        await as(
          ids.cashierA,
          "select id from public.daily_reports where period='night'",
        )
      ).rows.length,
      0,
    );
    assert.equal(
      (await as(ids.cashierA, "select amount from public.report_lines_app"))
        .rows[0].amount,
      "20.00",
    );
    await assert.rejects(
      as(
        ids.cashierA,
        `insert into public.report_lines(company_id,report_id,balance_type_id,amount) values ('${companyA}','${report}','${typeA}',25)`,
      ),
    );
    await as(
      ids.adminA,
      `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','funding','${fundingA}',0,110,'Correct test amount','${ids.adminA}')`,
    );
    assert.equal(
      (
        await as(
          ids.adminA,
          "select original_amount,corrected_amount from public.corrections_app",
        )
      ).rows[0].original_amount,
      "100.00",
    );
    assert.equal(
      (await as(ids.platform, "select id from public.corrections_app")).rows
        .length,
      0,
    );
    await db.exec(
      `update public.profiles set active=false where id='${ids.cashierA}'`,
    );
    assert.equal(
      (await as(ids.cashierA, "select id from public.allocations_app")).rows
        .length,
      0,
    );
    await db.exec(
      `update public.profiles set active=true where id='${ids.cashierA}'`,
    );
    assert.equal(
      (await as(ids.cashierA, "select id from public.allocations_app")).rows
        .length,
      1,
    );
    await as(
      ids.platform,
      `select public.set_subscription('${companyA}','expired','2026-01-01','2026-12-13','test')`,
    );
    assert.equal(
      (await as(ids.adminA, "select id from public.fundings_app")).rows.length,
      1,
    );
    await assert.rejects(
      as(
        ids.adminA,
        `insert into public.fundings(company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('${companyA}','${ids.confirmerA}','${typeA}','2026-12-14',1,'${ids.adminA}')`,
      ),
    );
  } finally {
    await db.close();
  }
});
