import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("boss_remittance_reports migration enforces Telecel (confirmer) and MTN (2 customer_care per shift) rules and RLS", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      `create schema auth;
       create table auth.users(id uuid primary key);
       create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
       create role authenticated;
       create role anon;
       create role service_role;
       grant usage on schema auth to authenticated, service_role;`,
    );

    const initial = (
      await readFile(
        new URL("../supabase/migrations/202612140001_initial.sql", import.meta.url),
        "utf8",
      )
    ).replace("create extension if not exists pgcrypto;", "");
    await db.exec(initial);

    const accountDeletion = await readFile(
      new URL("../supabase/migrations/202612190018_account_deletion.sql", import.meta.url),
      "utf8",
    );
    // app_account_enabled() is defined in account_deletion; provide a minimal stub if needed or run only what's required
    if (!accountDeletion.includes("create or replace function public.app_account_enabled")) {
      await db.exec(
        `create or replace function public.app_account_enabled() returns boolean language sql stable security definer set search_path = '' as $$ select true $$;`,
      );
    } else {
      await db.exec(
        `create or replace function public.app_account_enabled() returns boolean language sql stable security definer set search_path = '' as $$ select exists(select 1 from public.profiles where id = (select auth.uid()) and active = true) $$;
         grant execute on function public.app_account_enabled() to authenticated;`,
      );
    }

    const migration = await readFile(
      new URL(
        "../supabase/migrations/202612290047_boss_remittances_and_customer_care.sql",
        import.meta.url,
      ),
      "utf8",
    );
    await db.exec(migration);

    const ids = {
      platform: "00000000-0000-4000-8000-000000000001",
      adminA: "00000000-0000-4000-8000-000000000002",
      adminB: "00000000-0000-4000-8000-000000000003",
      confirmerA: "00000000-0000-4000-8000-000000000004",
      cc1: "00000000-0000-4000-8000-000000000005",
      cc2: "00000000-0000-4000-8000-000000000006",
      cc3: "00000000-0000-4000-8000-000000000007",
    };
    const companyA = "10000000-0000-4000-8000-000000000001";
    const companyB = "10000000-0000-4000-8000-000000000002";

    await db.exec(
      `insert into auth.users(id) values ${Object.values(ids).map((id) => `('${id}')`).join(",")};`,
    );
    await db.exec(
      `insert into public.companies(id,name,contact_email,subscription_status) values ('${companyA}','Alpha','a@test.local','active'),('${companyB}','Beta','b@test.local','active');`,
    );
    await db.exec(
      `insert into public.profiles(id,company_id,full_name,email,role) values
        ('${ids.platform}',null,'Owner','p@test.local','platform_admin'),
        ('${ids.adminA}','${companyA}','Admin A','aa@test.local','company_admin'),
        ('${ids.adminB}','${companyB}','Admin B','ab@test.local','company_admin'),
        ('${ids.confirmerA}','${companyA}','Confirmer A','ca@test.local','confirmer'),
        ('${ids.cc1}','${companyA}','Customer Care One','cc1@test.local','customer_care'),
        ('${ids.cc2}','${companyA}','Customer Care Two','cc2@test.local','customer_care'),
        ('${ids.cc3}','${companyA}','Customer Care Three','cc3@test.local','customer_care');`,
    );

    // Valid Confirmer Telecel reports at 12pm, 5pm (morning) and 5am (night)
    await db.exec(`
      insert into public.boss_remittance_reports(company_id,actor_id,reporter_role,channel,business_date,period,report_slot,slot_seat,staff_name,amount,notes) values
      ('${companyA}','${ids.confirmerA}','confirmer','telecel','2026-12-29','morning','12pm',1,'Confirmer A',1200.50,'noon batch'),
      ('${companyA}','${ids.confirmerA}','confirmer','telecel','2026-12-29','morning','5pm',1,'Confirmer A',2500.00,'evening batch'),
      ('${companyA}','${ids.confirmerA}','confirmer','telecel','2026-12-29','night','5am',1,'Confirmer A',900.00,'night batch');
    `);

    // Valid Customer Care MTN reports (2 staff on the same 12pm slot)
    await db.exec(`
      insert into public.boss_remittance_reports(company_id,actor_id,reporter_role,channel,business_date,period,report_slot,slot_seat,staff_name,amount,notes) values
      ('${companyA}','${ids.cc1}','customer_care','mtn','2026-12-29','morning','12pm',1,'Customer Care One',3100.00,'desk 1'),
      ('${companyA}','${ids.cc2}','customer_care','mtn','2026-12-29','morning','12pm',2,'Customer Care Two',2850.25,'desk 2');
    `);

    // Invalid: confirmer reporting MTN should fail
    await assert.rejects(
      db.exec(`
        insert into public.boss_remittance_reports(company_id,actor_id,reporter_role,channel,business_date,period,report_slot,slot_seat,staff_name,amount)
        values ('${companyA}','${ids.confirmerA}','confirmer','mtn','2026-12-29','morning','12pm',1,'Confirmer A',100);
      `),
    );

    // Invalid: customer_care reporting Telecel should fail
    await assert.rejects(
      db.exec(`
        insert into public.boss_remittance_reports(company_id,actor_id,reporter_role,channel,business_date,period,report_slot,slot_seat,staff_name,amount)
        values ('${companyA}','${ids.cc1}','customer_care','telecel','2026-12-29','morning','12pm',1,'Customer Care One',100);
      `),
    );

    // Invalid: 5am with morning period should fail
    await assert.rejects(
      db.exec(`
        insert into public.boss_remittance_reports(company_id,actor_id,reporter_role,channel,business_date,period,report_slot,slot_seat,staff_name,amount)
        values ('${companyA}','${ids.cc1}','customer_care','mtn','2026-12-29','morning','5am',1,'Customer Care One',100);
      `),
    );

    // Invalid: 3rd seat for Customer Care should fail
    await assert.rejects(
      db.exec(`
        insert into public.boss_remittance_reports(company_id,actor_id,reporter_role,channel,business_date,period,report_slot,slot_seat,staff_name,amount)
        values ('${companyA}','${ids.cc3}','customer_care','mtn','2026-12-29','morning','12pm',3,'Customer Care Three',100);
      `),
    );

    async function as(id, query) {
      await db.exec(`set role authenticated; set request.jwt.claim.sub='${id}';`);
      try {
        return await db.query(query);
      } finally {
        await db.exec("reset role; reset request.jwt.claim.sub;");
      }
    }

    // Admin A sees all 5 rows for company A with decimal text amounts
    const adminARows = (await as(ids.adminA, "select reporter_role, channel, report_slot, slot_seat, amount from public.boss_remittance_reports_app order by reporter_role, report_slot, slot_seat")).rows;
    assert.equal(adminARows.length, 5);
    assert.equal(typeof adminARows[0].amount, "string");

    // Admin B and Platform Admin see 0 rows
    assert.equal((await as(ids.adminB, "select id from public.boss_remittance_reports_app")).rows.length, 0);
    assert.equal((await as(ids.platform, "select id from public.boss_remittance_reports_app")).rows.length, 0);

    // Confirmer A sees only their own 3 Telecel rows
    const confirmerRows = (await as(ids.confirmerA, "select channel from public.boss_remittance_reports_app")).rows;
    assert.equal(confirmerRows.length, 3);
    assert.ok(confirmerRows.every((r) => r.channel === "telecel"));
  } finally {
    await db.close();
  }
});
