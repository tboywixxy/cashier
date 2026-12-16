import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("migration installs and isolates financial records by role and company", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      `create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; create schema storage; create table storage.buckets(id text primary key,name text not null,public boolean,file_size_limit integer,allowed_mime_types text[]); create role authenticated; create role anon; grant usage on schema auth to authenticated;`,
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
    const activity = await readFile(
      new URL("../supabase/migrations/202612150002_activity_history.sql", import.meta.url),
      "utf8",
    );
    await db.exec(activity);
    const balances = await readFile(
      new URL("../supabase/migrations/202612150003_confirmer_balances.sql", import.meta.url),
      "utf8",
    );
    await db.exec(balances);
    const logos = await readFile(
      new URL("../supabase/migrations/202612150004_company_logo.sql", import.meta.url),
      "utf8",
    );
    await db.exec(logos);
    const staffActivityScope = await readFile(
      new URL("../supabase/migrations/202612150006_staff_activity_scope.sql", import.meta.url),
      "utf8",
    );
    await db.exec(staffActivityScope);
    const sameDayCorrections = await readFile(
      new URL("../supabase/migrations/202612160001_cashier_same_day_corrections.sql", import.meta.url),
      "utf8",
    );
    await db.exec(sameDayCorrections);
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
    assert.equal((await as(ids.adminA, `select public.set_company_logo('${companyA}/00000000-0000-4000-8000-000000000001.png')`)).rows.length, 1);
    assert.equal((await as(ids.adminA, "select logo_path from public.companies")).rows[0].logo_path, `${companyA}/00000000-0000-4000-8000-000000000001.png`);
    assert.equal((await as(ids.adminB, "select logo_path from public.companies")).rows[0].logo_path, null);
    await assert.rejects(as(ids.cashierA, `select public.set_company_logo('${companyA}/00000000-0000-4000-8000-000000000002.png')`));
    await assert.rejects(as(ids.adminA, `select public.set_company_logo('${companyB}/00000000-0000-4000-8000-000000000003.png')`));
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
        `select public.submit_daily_report((now() at time zone 'Africa/Lagos')::date - 1,'morning','Test','[{"balance_type_id":"${typeA}","amount":"20.00"}]'::jsonb)`,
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
    const reportLineId = (
      await as(ids.cashierA, "select id from public.report_lines_app")
    ).rows[0].id;
    await as(
      ids.adminA,
      `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','report_line','${reportLineId}',0,25,'Fix missed amount','${ids.adminA}')`,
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
      (await as(ids.cashierA, "select author_name from public.corrections_app where target_kind='report_line'")).rows[0].author_name,
      "Admin Alpha",
    );
    const correctionActivity = await as(
      ids.confirmerA,
      "select actor_id, affected_actor_id, details from public.audit_events where action='record.corrected'",
    );
    assert.equal(correctionActivity.rows.length, 1);
    assert.equal(correctionActivity.rows[0].actor_id, ids.adminA);
    assert.equal(correctionActivity.rows[0].affected_actor_id, ids.confirmerA);
    assert.equal(correctionActivity.rows[0].details.before, "100.00");
    assert.equal(correctionActivity.rows[0].details.after, "110.00");
    assert.equal(
      (await as(ids.cashierA, "select id from public.audit_events where action='record.corrected'")).rows.length,
      1,
    );
    assert.equal(
      (await as(ids.cashierA2, "select id from public.audit_events where action='record.corrected'")).rows.length,
      0,
    );
    await db.exec(`
      insert into public.audit_events(company_id,actor_id,affected_actor_id,action,subject_id,details)
      values
        ('${companyA}','${ids.adminA}','${ids.cashierA}','staff.invited','${ids.cashierA}','{"actor_name":"Admin Alpha"}'),
        ('${companyA}','${ids.adminA}','${ids.confirmerA}','staff.reactivated','${ids.confirmerA}','{"actor_name":"Admin Alpha"}'),
        ('${companyA}','${ids.adminA}',null,'balance_type.updated','${typeA}','{"actor_name":"Admin Alpha"}');
    `);
    assert.equal((await as(ids.cashierA, "select id from public.audit_events where action='staff.invited'")).rows.length, 0);
    assert.equal((await as(ids.confirmerA, "select id from public.audit_events where action='staff.reactivated'")).rows.length, 0);
    assert.equal((await as(ids.cashierA, "select id from public.audit_events where action='balance_type.updated'")).rows.length, 0);
    assert.equal((await as(ids.adminA, "select id from public.audit_events where action like 'staff.%'")).rows.length, 2);
    await assert.rejects(as(
      ids.cashierA,
      `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','report_line','${reportLineId}',0,26,'Update previous day amount','${ids.cashierA}')`,
    ));
    const todayReport = (
      await as(ids.cashierA, `select public.submit_daily_report((now() at time zone 'Africa/Lagos')::date,'morning','Today','[{"balance_type_id":"${typeA}","amount":"30.00"}]'::jsonb)`)
    ).rows[0].submit_daily_report;
    const todayLineId = (
      await as(ids.cashierA, `select id from public.report_lines_app where report_id='${todayReport}'`)
    ).rows[0].id;
    await as(ids.cashierA, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','report_line','${todayLineId}',0,31,'Correct today amount','${ids.cashierA}')`);
    assert.equal(
      (await as(ids.adminA, `select author_name from public.corrections_app where target_id='${todayLineId}' order by created_at desc, id desc limit 1`)).rows[0].author_name,
      "Cashier Alpha",
    );
    assert.equal(
      (await as(ids.adminA, `select id from public.audit_events where action='record.corrected' and affected_actor_id='${ids.cashierA}'`)).rows.length,
      2,
    );
    assert.equal(
      (await as(ids.cashierA, "select id from public.audit_events where action='allocation.created'")).rows.length,
      1,
    );
    const snapshotId = "50000000-0000-4000-8000-000000000001";
    await as(ids.confirmerA, `insert into public.balance_snapshots(id,company_id,confirmer_id,business_date,period,kind,balance_type_id,amount,created_by) values ('${snapshotId}','${companyA}','${ids.confirmerA}','2026-11-03','morning','opening','${typeA}',2181153.62,'${ids.confirmerA}')`);
    for (const person of [ids.adminA, ids.confirmerA])
      assert.equal((await as(person, `select id from public.balance_snapshots_app where id='${snapshotId}'`)).rows.length, 1);
    for (const person of [ids.adminB, ids.confirmerB, ids.cashierA, ids.platform])
      assert.equal((await as(person, `select id from public.balance_snapshots_app where id='${snapshotId}'`)).rows.length, 0);
    await assert.rejects(as(ids.confirmerA, `insert into public.balance_snapshots(company_id,confirmer_id,business_date,period,kind,balance_type_id,amount,created_by) values ('${companyA}','${ids.confirmerA}','2026-11-03','morning','opening','${typeA}',1,'${ids.confirmerA}')`));
    await assert.rejects(as(ids.adminA, `update public.balance_snapshots set amount=1 where id='${snapshotId}'`));
    await assert.rejects(as(ids.cashierA, `insert into public.balance_snapshots(company_id,confirmer_id,business_date,period,kind,balance_type_id,amount,created_by) values ('${companyA}','${ids.confirmerA}','2026-11-03','night','closing','${typeA}',1,'${ids.cashierA}')`));
    await as(ids.adminA, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','balance_snapshot','${snapshotId}',0,2181160.00,'Corrected starting balance','${ids.adminA}')`);
    assert.equal((await as(ids.confirmerA, `select author_name,corrected_amount from public.corrections_app where target_id='${snapshotId}'`)).rows[0].author_name, "Admin Alpha");
    assert.equal((await as(ids.confirmerA, `select affected_actor_id from public.audit_events where action='record.corrected' and subject_id in (select id from public.corrections where target_id='${snapshotId}')`)).rows[0].affected_actor_id, ids.confirmerA);
    assert.equal((await as(ids.cashierA, `select id from public.corrections_app where target_id='${snapshotId}'`)).rows.length, 0);
    await as(ids.confirmerA, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','balance_snapshot','${snapshotId}',0,2181162.62,'Corrected prior date','${ids.confirmerA}')`);
    assert.equal((await as(ids.adminA, `select original_amount,corrected_amount from public.corrections_app where target_id='${snapshotId}' order by created_at desc, id desc limit 1`)).rows[0].original_amount, "2181160.00");
    await assert.rejects(as(ids.confirmerB, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyB}','balance_snapshot','${snapshotId}',0,1,'Wrong company','${ids.confirmerB}')`));
    await assert.rejects(
      as(ids.adminA, "update public.audit_events set action='changed' where action='record.corrected'"),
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
