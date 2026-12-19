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
    const dailyMigration = await readFile(new URL("../supabase/migrations/202612160002_daily_records.sql", import.meta.url), "utf8");
    await db.exec(dailyMigration);
    assert.equal((await as(ids.confirmerA, `select period from public.balance_snapshots where id='${snapshotId}'`)).rows[0].period, "morning");
    await assert.rejects(as(ids.confirmerA, `insert into public.balance_snapshots(company_id,confirmer_id,business_date,period,kind,balance_type_id,amount,created_by) values ('${companyA}','${ids.confirmerA}','2026-11-03','daily','opening','${typeA}',1,'${ids.confirmerA}')`));
    await as(ids.confirmerA, `insert into public.balance_snapshots(company_id,confirmer_id,business_date,period,kind,balance_type_id,amount,created_by) values ('${companyA}','${ids.confirmerA}','2026-11-03','daily','closing','${typeA}',2178162.62,'${ids.confirmerA}')`);
    await assert.rejects(as(ids.confirmerA, `insert into public.balance_snapshots(company_id,confirmer_id,business_date,period,kind,balance_type_id,amount,created_by) values ('${companyA}','${ids.confirmerA}','2026-11-03','daily','closing','${typeA}',1,'${ids.confirmerA}')`));
    await as(ids.cashierA, `select public.submit_daily_report('2026-11-03','daily','','[{"balance_type_id":"${typeA}","amount":"20.00"}]'::jsonb)`);
    await assert.rejects(as(ids.cashierA, `select public.submit_daily_report('2026-11-03','daily','','[{"balance_type_id":"${typeA}","amount":"20.00"}]'::jsonb)`));
    await assert.rejects(as(ids.cashierA, `select public.submit_daily_report('2026-11-04','night','','[{"balance_type_id":"${typeA}","amount":"20.00"}]'::jsonb)`));
    const deviceMigration = await readFile(new URL("../supabase/migrations/202612160003_device_shift_foundation.sql", import.meta.url), "utf8");
    await db.exec(deviceMigration);
    const device = (await as(ids.adminA, `select public.add_device('Device 1') as id`)).rows[0].id;
    await assert.rejects(as(ids.cashierA, `select public.add_device('Forbidden')`));
    assert.equal((await as(ids.platform, `select id from public.devices`)).rows.length, 0);
    const morning = (await as(ids.adminA, `select public.assign_device_shift('${device}','${ids.cashierA}','2026-11-03','morning') as id`)).rows[0].id;
    const night = (await as(ids.adminA, `select public.assign_device_shift('${device}','${ids.cashierA2}','2026-11-03','night') as id`)).rows[0].id;
    await assert.rejects(as(ids.cashierA2, `select public.open_device_shift('${morning}','[]'::jsonb)`));
    const opening = JSON.stringify([{ balance_type_id: typeA, amount: '100.00', reason: 'Initial balance' }]);
    await as(ids.cashierA, `select public.open_device_shift('${morning}','${opening}'::jsonb)`);
    await assert.rejects(as(ids.cashierA2, `select public.open_device_shift('${night}','${opening}'::jsonb)`));
    await assert.rejects(as(ids.confirmerA, `select public.review_device_shift('${morning}','')`));
    await as(ids.confirmerA, `select public.review_device_shift('${morning}','Initial handover reviewed')`);
    await as(ids.cashierA, `select public.record_device_movement('${morning}','${typeA}','fee','decrease',10,'Fee')`);
    await assert.rejects(as(ids.cashierA, `select public.close_device_shift('${morning}','[]'::jsonb)`));
    await db.exec('grant execute on function public.close_device_shift(uuid,jsonb) to authenticated');
    const badClose = JSON.stringify([{ balance_type_id: typeA, amount: '89.00' }]);
    await assert.rejects(as(ids.cashierA, `select public.close_device_shift('${morning}','${badClose}'::jsonb)`));
    const closing = JSON.stringify([{ balance_type_id: typeA, amount: '89.00', reason: 'Count difference' }]);
    await as(ids.cashierA, `select public.close_device_shift('${morning}','${closing}'::jsonb)`);
    assert.equal((await as(ids.confirmerA, `select expected_closing from public.device_shift_balances_app where shift_id='${morning}'`)).rows[0].expected_closing, '90.00');
    await as(ids.confirmerA, `select public.review_device_shift('${morning}','Reviewed difference')`);
    const nightOpen = JSON.stringify([{ balance_type_id: typeA, amount: '89.00' }]);
    await as(ids.cashierA2, `select public.open_device_shift('${night}','${nightOpen}'::jsonb)`);
    assert.equal((await as(ids.cashierA2, `select previous_closing from public.device_shift_balances_app where shift_id='${night}'`)).rows[0].previous_closing, '89.00');
    assert.equal((await as(ids.cashierA, `select id from public.device_shifts where id='${night}'`)).rows.length, 0);
    await as(ids.cashierA2, `select public.close_device_shift('${night}','${nightOpen}'::jsonb)`);
    await as(ids.confirmerA, `select public.review_device_shift('${night}','')`);
    const nextMorning = (await as(ids.adminA, `select public.assign_device_shift('${device}','${ids.cashierA}','2026-11-04','morning') as id`)).rows[0].id;
    await as(ids.cashierA, `select public.open_device_shift('${nextMorning}','${nightOpen}'::jsonb)`);
    assert.equal((await as(ids.cashierA, `select previous_closing from public.device_shift_balances_app where shift_id='${nextMorning}'`)).rows[0].previous_closing, '89.00');

    assert.equal((await as(ids.platform, `select id from public.device_shift_balances`)).rows.length, 0);
    const simpleShiftMigration = await readFile(new URL("../supabase/migrations/202612160004_simple_shift_flow.sql", import.meta.url), "utf8");
    await db.exec(simpleShiftMigration);
    const deviceTwo = (await as(ids.adminA, `select public.add_device('Device 2') as id`)).rows[0].id;
    const simpleShift = (await as(ids.adminA, `select public.assign_device_shift('${deviceTwo}','${ids.cashierA}','2026-11-05','night') as id`)).rows[0].id;
    await as(ids.adminA, `select public.reassign_device_shift('${simpleShift}','${ids.cashierA2}')`);
    await as(ids.adminA, `select public.reassign_device_shift('${simpleShift}','${ids.cashierA}')`);
    const before = (await as(ids.confirmerA, `select available from public.confirmer_available() where balance_type_id='${typeA}'`)).rows[0].available;
    await assert.rejects(as(ids.confirmerA, `insert into public.allocations(company_id,cashier_id,business_date,balance_type_id,amount,created_by) values ('${companyA}','${ids.cashierA}','2026-11-05','${typeA}',10,'${ids.confirmerA}')`));
    await as(ids.confirmerA, `insert into public.allocations(company_id,cashier_id,business_date,balance_type_id,amount,created_by,device_shift_id) values ('${companyA}','${ids.cashierA}','2026-11-05','${typeA}',10,'${ids.confirmerA}','${simpleShift}')`);
    await assert.rejects(as(ids.adminA, `select public.reassign_device_shift('${simpleShift}','${ids.cashierA2}')`));
    const after = (await as(ids.confirmerA, `select available from public.confirmer_available() where balance_type_id='${typeA}'`)).rows[0].available;
    assert.equal(Number(before) - Number(after), 10);
    await assert.rejects(as(ids.adminA, `select * from public.confirmer_available()`));
    const simpleOpening = JSON.stringify([{ balance_type_id: typeA, amount: '100', reason: 'First shift' }]);
    await as(ids.cashierA, `select public.open_device_shift('${simpleShift}','${simpleOpening}'::jsonb)`);
    await assert.rejects(as(ids.confirmerA, `select public.review_device_shift('${simpleShift}','No authority')`));
    await as(ids.adminA, `select public.review_device_shift('${simpleShift}','First handover checked')`);
    await assert.rejects(as(ids.cashierA, `select public.close_device_shift('${simpleShift}','${simpleOpening}'::jsonb)`));
    const reportLines = JSON.stringify([{ label: 'VODA', amount: '10000' }, { label: 'MTN', amount: '45000' }, { label: 'MONIEPOINT', amount: '5000000' }]);
    await as(ids.cashierA, `select public.submit_device_shift_report('${simpleShift}','${reportLines}'::jsonb,'')`);
    assert.equal((await as(ids.cashierA2, `select id from public.device_shift_reports where shift_id='${simpleShift}'`)).rows.length, 0);
    assert.equal((await as(ids.adminB, `select id from public.device_shift_reports where shift_id='${simpleShift}'`)).rows.length, 0, 'another company cannot read a known shift report');
    assert.equal((await as(ids.cashierA2, `select id from public.device_shift_balances where shift_id='${simpleShift}'`)).rows.length, 0, 'another cashier cannot read known shift balances');
    assert.equal((await as(ids.adminB, `select id from public.device_shift_balances where shift_id='${simpleShift}'`)).rows.length, 0, 'another company cannot read known shift balances');
    assert.equal((await as(ids.adminA, `select id from public.device_shift_reports where shift_id='${simpleShift}'`)).rows.length, 1, 'own admin can read the report');
    assert.equal((await as(ids.platform, `select id from public.device_shift_reports where shift_id='${simpleShift}'`)).rows.length, 0);
    assert.equal((await as(ids.cashierA, `select label,amount from public.device_shift_report_lines_app where label='MONIEPOINT'`)).rows[0].amount, '5000000.00');
    assert.equal((await as(ids.cashierA, `select id from public.device_shift_report_lines_app where label in ('VODA','MTN','MONIEPOINT')`)).rows.length, 3);
    const reportLine = (await as(ids.cashierA, `select id from public.device_shift_report_lines_app where label='MONIEPOINT'`)).rows[0].id;
    await assert.rejects(as(ids.confirmerA, `select public.correct_device_report_line('${reportLine}',4999999,'Test correction')`));
    await as(ids.adminA, `select public.correct_device_report_line('${reportLine}',4999999,'Test correction')`);
    assert.equal((await as(ids.cashierA, `select corrected_amount from public.device_report_corrections_app where line_id='${reportLine}'`)).rows[0].corrected_amount, '4999999.00');
    await as(ids.cashierA, `select public.close_device_shift('${simpleShift}','${simpleOpening}'::jsonb)`);
    const simpleBalance = (await as(ids.adminA, `select expected_closing,actual_closing from public.device_shift_balances_app where shift_id='${simpleShift}'`)).rows[0];
    assert.equal(simpleBalance.expected_closing, null);
    assert.equal(simpleBalance.actual_closing, '100.00');
    await as(ids.adminA, `select public.review_device_shift('${simpleShift}','')`);
    const transferMigration = await readFile(new URL("../supabase/migrations/202612160005_transfer_confirmation.sql", import.meta.url), "utf8");
    await db.exec(transferMigration);
    const confirmerCorrections = await readFile(new URL("../supabase/migrations/202612160009_confirmer_allocation_corrections.sql", import.meta.url), "utf8");
    await db.exec(confirmerCorrections);
    const flowType = '20000000-0000-4000-8000-000000000099';
    await db.exec(`insert into public.balance_types(id,company_id,name) values ('${flowType}','${companyA}','Flow test')`);
    const flowFunding = '30000000-0000-4000-8000-000000000099';
    await as(ids.adminA, `insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('${flowFunding}','${companyA}','${ids.confirmerA}','${flowType}','2026-11-05',50,'${ids.adminA}')`);
    await assert.rejects(as(ids.confirmerA, `insert into public.receipts(company_id,funding_id,balance_type_id,business_date,amount,created_by) values ('${companyA}','${flowFunding}','${flowType}','2026-11-05',50,'${ids.confirmerA}')`));
    await as(ids.confirmerA, `select public.set_confirmer_initial_balance('${flowType}',10)`);
    await assert.rejects(as(ids.confirmerA, `select public.set_confirmer_initial_balance('${flowType}',10)`));
    const available = async () => (await as(ids.confirmerA, `select available from public.confirmer_available() where balance_type_id='${flowType}'`)).rows[0].available;
    assert.equal(await available(), '10.00');
    await assert.rejects(as(ids.cashierA, `select public.transfer_answer('funding','${flowFunding}',50,'confirmed','')`));
    await assert.rejects(as(ids.confirmerA, `select public.transfer_answer('funding','${flowFunding}',49,'confirmed','')`));
    await as(ids.confirmerA, `select public.transfer_answer('funding','${flowFunding}',50,'confirmed','')`);
    assert.equal(await available(), '60.00');
    await assert.rejects(as(ids.confirmerA, `select public.transfer_answer('funding','${flowFunding}',50,'confirmed','')`));
    const flowAllocation='40000000-0000-4000-8000-000000000099';
    const flowShift = (await as(ids.adminA, `select public.assign_device_shift('${deviceTwo}','${ids.cashierA}','2026-11-06','morning') as id`)).rows[0].id;
    await as(ids.confirmerA, `insert into public.allocations(id,company_id,cashier_id,business_date,balance_type_id,amount,created_by,device_shift_id) values ('${flowAllocation}','${companyA}','${ids.cashierA}','2026-11-06','${flowType}',40,'${ids.confirmerA}','${flowShift}')`);
    assert.equal(await available(), '20.00');
    await assert.rejects(as(ids.confirmerA, `insert into public.allocations(company_id,cashier_id,business_date,balance_type_id,amount,created_by,device_shift_id) values ('${companyA}','${ids.cashierA}','2026-11-06','${flowType}',21,'${ids.confirmerA}','${flowShift}')`));
    await assert.rejects(as(ids.cashierA2, `select public.transfer_answer('allocation','${flowAllocation}',40,'confirmed','')`));
    await as(ids.cashierA, `select public.transfer_answer('allocation','${flowAllocation}',40,'disputed','Not received')`);
    assert.equal(await available(), '20.00');
    const dispute = (await as(ids.adminA, `select id from public.transfer_responses where allocation_id='${flowAllocation}'`)).rows[0].id;
    assert.equal((await as(ids.adminA, `select business_date from public.open_transfer_problems()`)).rows.length,1);
    await assert.rejects(as(ids.platform, `select business_date from public.open_transfer_problems()`));
    await assert.rejects(as(ids.confirmerB, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','allocation','${flowAllocation}',0,41,'Wrong confirmer','${ids.confirmerB}')`));
    await as(ids.confirmerA, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','allocation','${flowAllocation}',0,41,'Resolve cashier problem','${ids.confirmerA}')`);
    assert.equal(await available(), '19.00');
    await assert.rejects(as(ids.adminA, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','allocation','${flowAllocation}',0,60.01,'Exceeds available and sent','${ids.adminA}')`), /Insufficient available balance for correction/);
    await as(ids.adminA, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','allocation','${flowAllocation}',0,60,'Uses available and sent','${ids.adminA}')`);
    assert.equal(await available(), '0.00');
    await as(ids.adminA, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','allocation','${flowAllocation}',0,45,'Fix amount','${ids.adminA}')`);
    assert.equal(await available(), '15.00');
    await assert.rejects(as(ids.confirmerB, `select public.resolve_allocation_problem('${dispute}',45,'Wrong confirmer')`));
    await assert.rejects(as(ids.cashierA, `select public.resolve_allocation_problem('${dispute}',45,'Wrong role')`));
    const correctionCount = (await as(ids.adminA, `select count(*)::integer as count from public.corrections where target_kind='allocation' and target_id='${flowAllocation}'`)).rows[0].count;
    await as(ids.confirmerA, `select public.resolve_allocation_problem('${dispute}',45,'Network delay cleared; please check again')`);
    assert.equal((await as(ids.adminA, `select count(*)::integer as count from public.corrections where target_kind='allocation' and target_id='${flowAllocation}'`)).rows[0].count, correctionCount, 'same-amount resolution does not create a correction');
    await assert.rejects(as(ids.confirmerA, `select public.resolve_allocation_problem('${dispute}',45,'Duplicate resolution')`));
    await assert.rejects(as(ids.adminA, `select public.review_transfer_problem('${dispute}','Duplicate review')`));
    assert.equal((await as(ids.adminA, `select business_date from public.open_transfer_problems()`)).rows.length,0);
    await assert.rejects(as(ids.confirmerA, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','allocation','${flowAllocation}',0,46,'After review','${ids.confirmerA}')`));
    await assert.rejects(as(ids.cashierA, `select public.transfer_answer('allocation','${flowAllocation}',40,'confirmed','')`));
    await as(ids.cashierA, `select public.transfer_answer('allocation','${flowAllocation}',45,'confirmed','')`);
    await assert.rejects(as(ids.cashierA, `select public.transfer_answer('allocation','${flowAllocation}',45,'confirmed','')`));
    assert.equal(await available(), '15.00');
    await assert.rejects(as(ids.adminA, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','allocation','${flowAllocation}',0,44,'After confirmation','${ids.adminA}')`));
    assert.equal((await as(ids.platform, `select id from public.transfer_responses where allocation_id='${flowAllocation}'`)).rows.length,0);
    assert.equal((await as(ids.cashierA2, `select id from public.transfer_responses where allocation_id='${flowAllocation}'`)).rows.length,0);
    assert.equal((await as(ids.confirmerA, `select id from public.transfer_responses where allocation_id='${flowAllocation}'`)).rows.length,2);
    await assert.rejects(as(ids.cashierA, `insert into public.acknowledgements(company_id,allocation_id,cashier_id,status) values ('${companyA}','${flowAllocation}','${ids.cashierA}','received')`));
    await assert.rejects(as(ids.adminA, `select public.set_confirmer_initial_balance('${flowType}',100)`));
    await assert.rejects(as(ids.confirmerA, `select public.transfer_answer('funding','${fundingA}',100,'confirmed','')`));
    const disputedFunding='30000000-0000-4000-8000-000000000098';
    await as(ids.adminA, `insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by,sent_local) values ('${disputedFunding}','${companyA}','${ids.confirmerA}','${flowType}','2026-11-05',30,'${ids.adminA}','2026-11-05 10:30')`);
    assert.equal((await as(ids.adminA, `select sent_at::text from public.fundings_app where id='${disputedFunding}'`)).rows[0].sent_at, '2026-11-05 09:30:00+00');
    await as(ids.confirmerA, `select public.transfer_answer('funding','${disputedFunding}',30,'disputed','Amount is wrong')`);
    assert.equal(await available(), '15.00');
    const fundingDispute=(await as(ids.adminA, `select id from public.transfer_responses where funding_id='${disputedFunding}'`)).rows[0].id;
    await as(ids.adminA, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','funding','${disputedFunding}',0,25,'Correct amount','${ids.adminA}')`);
    await as(ids.adminA, `select public.review_transfer_problem('${fundingDispute}','Updated amount')`);
    await assert.rejects(as(ids.confirmerA, `select public.transfer_answer('funding','${disputedFunding}',30,'confirmed','')`));
    await as(ids.confirmerA, `select public.transfer_answer('funding','${disputedFunding}',25,'confirmed','')`);
    assert.equal(await available(), '40.00');
    const initialId = (await as(ids.confirmerA, `select id from public.confirmer_initial_balances where balance_type_id='${flowType}'`)).rows[0].id;
    await assert.rejects(as(ids.confirmerA, `select public.correct_confirmer_initial('${initialId}',11,'Test')`));
    await as(ids.adminA, `select public.correct_confirmer_initial('${initialId}',12,'Fix starting count')`);
    assert.equal(await available(), '42.00');
    assert.equal((await as(ids.platform, `select id from public.confirmer_initial_corrections where initial_id='${initialId}'`)).rows.length,0);
    assert.equal((await as(ids.cashierA, `select id from public.confirmer_initial_corrections where initial_id='${initialId}'`)).rows.length,0);
    await assert.rejects(as(ids.adminA, `select public.correct_confirmer_initial('${initialId}',12,'No change')`));
    const reservedType = '20000000-0000-4000-8000-000000000098';
    await db.exec(`insert into public.balance_types(id,company_id,name) values ('${reservedType}','${companyA}','Reserved test')`);
    await as(ids.confirmerA, `select public.set_confirmer_initial_balance('${reservedType}',100)`);
    const reservedShift=(await as(ids.adminA, `select public.assign_device_shift('${deviceTwo}','${ids.cashierA}','2026-11-07','morning') as id`)).rows[0].id;
    await as(ids.confirmerA, `insert into public.allocations(company_id,cashier_id,business_date,balance_type_id,amount,created_by,device_shift_id) values ('${companyA}','${ids.cashierA}','2026-11-07','${reservedType}',90,'${ids.confirmerA}','${reservedShift}')`);
    const reservedInitial=(await as(ids.confirmerA, `select id from public.confirmer_initial_balances where balance_type_id='${reservedType}'`)).rows[0].id;
    await assert.rejects(as(ids.adminA, `select public.correct_confirmer_initial('${reservedInitial}',50,'Would overdraw')`));

    const reportLimitMigration = await readFile(new URL("../supabase/migrations/202612160006_cashier_report_limits.sql", import.meta.url), "utf8");
    await db.exec(reportLimitMigration);
    assert.equal((await as(ids.cashierA, `select allocated from public.cashier_report_limits('2026-11-06') where balance_type_id='${flowType}'`)).rows[0].allocated, '45.00');
    assert.equal((await as(ids.cashierA2, `select allocated from public.cashier_report_limits('2026-11-06') where balance_type_id='${flowType}'`)).rows[0].allocated, '0');
    await assert.rejects(as(ids.confirmerA, `select * from public.cashier_report_limits('2026-11-06')`));
    await assert.rejects(as(ids.cashierA, `select public.submit_daily_report('2026-11-06','morning','','[{"balance_type_id":"${flowType}","amount":"45.01"}]'::jsonb)`));
    await as(ids.cashierA, `select public.submit_daily_report('2026-11-06','morning','','[{"balance_type_id":"${flowType}","amount":"45.00"}]'::jsonb)`);
    await as(ids.cashierA, `select public.submit_daily_report((now() at time zone 'Africa/Lagos')::date,'night','','[{"balance_type_id":"${flowType}","amount":"45.00"}]'::jsonb)`);
    const limitedLine = (await as(ids.cashierA, `select l.id from public.report_lines l join public.daily_reports r on r.id=l.report_id where r.cashier_id='${ids.cashierA}' and r.business_date=(now() at time zone 'Africa/Lagos')::date and r.period='night' and l.balance_type_id='${flowType}'`)).rows[0].id;
    await assert.rejects(as(ids.cashierA, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ('${companyA}','report_line','${limitedLine}',45,46,'Too high','${ids.cashierA}')`));
    const openingTypes = (await as(ids.adminA, `select id from public.balance_types where company_id='${companyA}' and active`)).rows;
    const openingLines = JSON.stringify(openingTypes.map(({ id }) => ({ balance_type_id: id, amount: "0", reason: "New shift" })));
    await as(ids.cashierA, `select public.open_device_shift('${reservedShift}','${openingLines}'::jsonb)`);
    await as(ids.adminA, `select public.review_device_shift('${reservedShift}','New shift')`);
    await assert.rejects(as(ids.cashierA, `select public.submit_device_shift_report('${reservedShift}','[{"label":"MTN","amount":"50"},{"label":"VODA","amount":"41"}]'::jsonb,'')`));
    await as(ids.cashierA, `select public.submit_device_shift_report('${reservedShift}','[{"label":"MTN","amount":"50"},{"label":"VODA","amount":"40"}]'::jsonb,'')`);

    const linkedShiftMigration = await readFile(new URL("../supabase/migrations/202612160007_link_device_shifts.sql", import.meta.url), "utf8");
    await db.exec(linkedShiftMigration);
    assert.equal((await as(ids.adminA, `select previous_shift_id from public.device_shifts where id='${night}'`)).rows[0].previous_shift_id, morning);
    const linkedDevice = (await as(ids.adminA, `select public.add_device('Linked device') as id`)).rows[0].id;
    const linkedMorning = (await as(ids.adminA, `select public.assign_device_shift('${linkedDevice}','${ids.cashierA}','2026-11-08','morning','') as id`)).rows[0].id;
    await as(ids.cashierA, `select public.open_device_shift('${linkedMorning}','${openingLines}'::jsonb)`);
    await as(ids.adminA, `select public.review_device_shift('${linkedMorning}','First opening checked')`);
    await as(ids.cashierA, `select public.submit_device_shift_report('${linkedMorning}','[{"label":"Takings","amount":"0"}]'::jsonb,'')`);
    await as(ids.cashierA, `select public.close_device_shift('${linkedMorning}','${openingLines}'::jsonb)`);
    await as(ids.adminA, `select public.review_device_shift('${linkedMorning}','')`);
    const linkedNight = (await as(ids.adminA, `select public.assign_device_shift('${linkedDevice}','${ids.cashierA2}','2026-11-08','night','') as id`)).rows[0].id;
    assert.equal((await as(ids.adminA, `select previous_shift_id from public.device_shifts where id='${linkedNight}'`)).rows[0].previous_shift_id, linkedMorning);
    assert.equal((await as(ids.cashierA2, `select previous_closing from public.device_handover('${linkedNight}') where balance_type_id='${typeA}'`)).rows[0].previous_closing, '0.00');
    const zeroOpening = JSON.stringify(openingTypes.map(({ id }) => ({ balance_type_id: id, amount: "0" })));
    await as(ids.cashierA2, `select public.open_device_shift('${linkedNight}','${zeroOpening}'::jsonb)`);
    assert.equal((await as(ids.cashierA2, `select status from public.device_shifts where id='${linkedNight}'`)).rows[0].status, 'open');
    const linkedNextMorning = (await as(ids.adminA, `select public.assign_device_shift('${linkedDevice}','${ids.cashierA}','2026-11-09','morning','') as id`)).rows[0].id;
    await assert.rejects(as(ids.cashierA, `select * from public.device_handover('${linkedNextMorning}')`));
    await as(ids.cashierA2, `select public.submit_device_shift_report('${linkedNight}','[{"label":"Takings","amount":"0"}]'::jsonb,'')`);
    await as(ids.cashierA2, `select public.close_device_shift('${linkedNight}','${zeroOpening}'::jsonb)`);
    await as(ids.adminA, `select public.review_device_shift('${linkedNight}','')`);
    await as(ids.cashierA, `select public.open_device_shift('${linkedNextMorning}','${zeroOpening}'::jsonb)`);
    await assert.rejects(as(ids.adminA, `select public.assign_device_shift('${linkedDevice}','${ids.cashierA2}','2026-11-10','morning','')`));
    const skippedNight = (await as(ids.adminA, `select public.assign_device_shift('${linkedDevice}','${ids.cashierA2}','2026-11-10','morning','No night cashier available') as id`)).rows[0].id;
    const skippedRow = (await as(ids.adminA, `select previous_shift_id,sequence_reason from public.device_shifts where id='${skippedNight}'`)).rows[0];
    assert.equal(skippedRow.previous_shift_id, linkedNextMorning);
    assert.equal(skippedRow.sequence_reason, 'No night cashier available');
    await assert.rejects(as(ids.cashierA2, `select * from public.device_handover('${skippedNight}')`));
    await as(ids.cashierA, `select public.submit_device_shift_report('${linkedNextMorning}','[{"label":"Takings","amount":"0"}]'::jsonb,'')`);
    await as(ids.cashierA, `select public.close_device_shift('${linkedNextMorning}','${zeroOpening}'::jsonb)`);
    await as(ids.adminA, `select public.review_device_shift('${linkedNextMorning}','')`);
    assert.equal((await as(ids.cashierA2, `select previous_closing from public.device_handover('${skippedNight}') where balance_type_id='${typeA}'`)).rows[0].previous_closing, '0.00');
    await as(ids.cashierA2, `select public.open_device_shift('${skippedNight}','${zeroOpening}'::jsonb)`);
    assert.equal((await as(ids.cashierA2, `select previous_closing from public.device_shift_balances_app where shift_id='${skippedNight}' and balance_type_id='${typeA}'`)).rows[0].previous_closing, '0.00');

    const standingAssignmentsMigration = await readFile(new URL("../supabase/migrations/202612160010_standing_device_shift_assignments.sql", import.meta.url), "utf8");
    await db.exec(standingAssignmentsMigration);
    await assert.rejects(as(ids.adminA, `select public.assign_device_shift('${linkedDevice}','${ids.cashierA}','2026-11-11','morning','')`));
    await assert.rejects(as(ids.adminA, `select public.reassign_device_shift('${linkedNextMorning}','${ids.cashierA2}')`));
    assert.equal((await as(ids.adminA, `select cashier_id from public.device_shift_assignments where device_id='${linkedDevice}' and period='morning'`)).rows[0].cashier_id, ids.cashierA2);
    const standingDevice = (await as(ids.adminA, `select public.add_device('Standing device') as id`)).rows[0].id;
    const morningAssignment = (await as(ids.adminA, `select public.set_device_shift_assignment('${standingDevice}','${ids.cashierA}','morning') as id`)).rows[0].id;
    const nightAssignment = (await as(ids.adminA, `select public.set_device_shift_assignment('${standingDevice}','${ids.cashierA2}','night') as id`)).rows[0].id;
    await assert.rejects(as(ids.adminB, `select public.set_device_shift_assignment('${standingDevice}','${ids.cashierA}','morning')`));
    await assert.rejects(as(ids.cashierA2, `select public.ensure_assigned_device_shift('${morningAssignment}','2026-11-11')`));
    const standingMorning = (await as(ids.cashierA, `select public.ensure_assigned_device_shift('${morningAssignment}','2026-11-11') as id`)).rows[0].id;
    assert.equal((await as(ids.confirmerA, `select public.ensure_assigned_device_shift('${morningAssignment}','2026-11-11') as id`)).rows[0].id, standingMorning);
    await as(ids.confirmerA, `select public.record_assigned_allocation('${morningAssignment}','2026-11-11',null,'${flowType}',1,'standing test','')`);
    assert.equal((await as(ids.cashierA, `select count(*)::int as total from public.allocations where device_shift_id='${standingMorning}'`)).rows[0].total, 1);
    await as(ids.adminA, `select public.set_device_shift_assignment('${standingDevice}','${ids.cashierA2}','morning')`);
    assert.equal((await as(ids.adminA, `select cashier_id from public.device_shifts where id='${standingMorning}'`)).rows[0].cashier_id, ids.cashierA);
    await assert.rejects(as(ids.cashierA, `select public.ensure_assigned_device_shift('${morningAssignment}','2026-11-12')`));
    await assert.rejects(as(ids.cashierA2, `select public.ensure_assigned_device_shift('${morningAssignment}','2026-11-11')`));
    const nextStandingMorning = (await as(ids.cashierA2, `select public.ensure_assigned_device_shift('${morningAssignment}','2026-11-12') as id`)).rows[0].id;
    assert.equal((await as(ids.adminA, `select previous_shift_id from public.device_shifts where id='${nextStandingMorning}'`)).rows[0].previous_shift_id, standingMorning);

    const futureFunding = '30000000-0000-4000-8000-000000000097';
    await as(ids.adminA, `insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by,sent_local) values ('${futureFunding}','${companyA}','${ids.confirmerA}','${flowType}',current_date,1,'${ids.adminA}',(now() at time zone 'Africa/Lagos') + interval '1 day')`);
    const sentTimeOrderMigration = await readFile(new URL("../supabase/migrations/202612160008_transfer_sent_time_order.sql", import.meta.url), "utf8");
    await db.exec(sentTimeOrderMigration);
    await assert.rejects(as(ids.confirmerA, `select public.transfer_answer('funding','${futureFunding}',1,'confirmed','')`), /Recorded sent time is in the future/);
    await assert.rejects(as(ids.adminA, `insert into public.fundings(company_id,confirmer_id,balance_type_id,business_date,amount,created_by,sent_local) values ('${companyA}','${ids.confirmerA}','${flowType}',current_date,1,'${ids.adminA}',(now() at time zone 'Africa/Lagos') + interval '1 day')`), /Sent date and time cannot be in the future/);
    await assert.rejects(as(ids.confirmerA, `insert into public.allocations(company_id,cashier_id,business_date,balance_type_id,amount,created_by,device_shift_id,sent_local) values ('${companyA}','${ids.cashierA}','2026-11-07','${reservedType}',1,'${ids.confirmerA}','${reservedShift}',(now() at time zone 'Africa/Lagos') + interval '1 day')`), /Sent date and time cannot be in the future/);

    const changedAllocation = '40000000-0000-4000-8000-000000000097';
    await as(ids.confirmerA, `insert into public.allocations(id,company_id,cashier_id,business_date,balance_type_id,amount,created_by,device_shift_id) values ('${changedAllocation}','${companyA}','${ids.cashierA}','2026-11-06','${flowType}',5,'${ids.confirmerA}','${flowShift}')`);
    await as(ids.cashierA, `select public.transfer_answer('allocation','${changedAllocation}',5,'disputed','Wrong amount')`);
    const changedDispute = (await as(ids.adminA, `select id from public.transfer_responses where allocation_id='${changedAllocation}'`)).rows[0].id;
    await as(ids.confirmerA, `select public.resolve_allocation_problem('${changedDispute}',4,'Correct amount is four')`);
    assert.equal((await as(ids.adminA, `select corrected_amount from public.corrections_app where target_id='${changedAllocation}'`)).rows[0].corrected_amount, '4.00');
    assert.equal((await as(ids.adminA, `select note from public.transfer_problem_reviews where response_id='${changedDispute}'`)).rows[0].note, 'Correct amount is four');
    await as(ids.cashierA, `select public.transfer_answer('allocation','${changedAllocation}',4,'confirmed','')`);

    await as(ids.cashierA, `select public.open_device_shift('${standingMorning}','${openingLines}'::jsonb)`);
    assert.equal((await as(ids.adminA, `select status from public.device_shifts where id='${standingMorning}'`)).rows[0].status, 'handover_review');
    const relaxedShiftMigration = await readFile(new URL("../supabase/migrations/202612160011_relax_device_shift_handover.sql", import.meta.url), "utf8");
    await db.exec(relaxedShiftMigration);
    assert.equal((await as(ids.adminA, `select status from public.device_shifts where id='${standingMorning}'`)).rows[0].status, 'open');
    assert.equal((await as(ids.cashierA2, `select previous_closing from public.device_handover('${nextStandingMorning}') where balance_type_id='${typeA}'`)).rows[0].previous_closing, null);
    const backfilledNight = (await as(ids.cashierA2, `select public.ensure_assigned_device_shift('${nightAssignment}','2026-11-11') as id`)).rows[0].id;
    assert.equal((await as(ids.adminA, `select previous_shift_id from public.device_shifts where id='${backfilledNight}'`)).rows[0].previous_shift_id, standingMorning);
    await as(ids.cashierA2, `select public.open_device_shift('${backfilledNight}','${zeroOpening}'::jsonb)`);
    await as(ids.cashierA2, `select public.open_device_shift('${nextStandingMorning}','${zeroOpening}'::jsonb)`);
    assert.equal((await as(ids.cashierA2, `select status from public.device_shifts where id='${nextStandingMorning}'`)).rows[0].status, 'open');
    await as(ids.cashierA2, `select public.submit_device_shift_report('${nextStandingMorning}','[{"label":"Takings","amount":"0"}]'::jsonb,'')`);
    await as(ids.cashierA2, `select public.close_device_shift('${nextStandingMorning}','${zeroOpening}'::jsonb)`);
    const laterMorning = (await as(ids.cashierA2, `select public.ensure_assigned_device_shift('${morningAssignment}','2026-11-13') as id`)).rows[0].id;
    await as(ids.cashierA2, `select public.open_device_shift('${laterMorning}','${zeroOpening}'::jsonb)`);
    assert.equal((await as(ids.adminA, `select status from public.device_shifts where id='${laterMorning}'`)).rows[0].status, 'open');

    const simpleSubmitMigration = await readFile(new URL("../supabase/migrations/202612160012_submit_device_shift.sql", import.meta.url), "utf8");
    await db.exec(simpleSubmitMigration);
    const reviewMigration = await readFile(new URL("../supabase/migrations/202612180013_shift_review_reconciliation.sql", import.meta.url), "utf8");
    const ledgerMigration = await readFile(new URL("../supabase/migrations/202612180014_admin_balance_ledger.sql", import.meta.url), "utf8");
    const exclusionsMigration = await readFile(new URL("../supabase/migrations/202612180015_reconciliation_exclusions.sql", import.meta.url), "utf8");
    const guardedReviewMigration = await readFile(new URL("../supabase/migrations/202612180016_guard_shift_review.sql", import.meta.url), "utf8");
    await db.exec(reviewMigration);
    await db.exec(ledgerMigration);
    await assert.rejects(db.exec(guardedReviewMigration), /Apply migrations through 202612180015/);
    await db.exec("rollback");
    // A legacy difference on an active shift must stop deployment before the
    // new guard can strand it. Roll back the deliberately synthetic record.
    await db.exec('begin');
    await db.exec(`insert into public.devices(id,company_id,name) values ('70000000-0000-4000-8000-000000000071','${companyA}','Legacy difference fixture')`);
    await db.exec(`insert into public.device_shifts(id,company_id,device_id,cashier_id,business_date,period,status,assigned_by) values
      ('80000000-0000-4000-8000-000000000071','${companyA}','70000000-0000-4000-8000-000000000071','${ids.cashierA2}','2026-11-14','morning','open','${ids.adminA}')`);
    await as(ids.confirmerA, `insert into public.allocations(id,company_id,cashier_id,business_date,balance_type_id,amount,created_by,device_shift_id) values
      ('40000000-0000-4000-8000-000000000071','${companyA}','${ids.cashierA2}','2026-11-14','${flowType}',1,'${ids.confirmerA}','80000000-0000-4000-8000-000000000071')`);
    await db.exec(`insert into public.acknowledgements(company_id,allocation_id,cashier_id,status,note) values
      ('${companyA}','40000000-0000-4000-8000-000000000071','${ids.cashierA2}','difference','Legacy short receipt')`);
    await assert.rejects(db.exec(exclusionsMigration), /Active shifts have legacy receipt differences/);
    await db.exec('rollback');
    assert.equal((await db.query("select to_regclass('public.reconciliation_exclusion_events') as table_name")).rows[0].table_name, null);
    await db.exec(exclusionsMigration);
    await db.exec(guardedReviewMigration);
    const meaningfulReviewMigration = await readFile(new URL("../supabase/migrations/202612180017_meaningful_shift_review.sql", import.meta.url), "utf8");
    await db.exec(meaningfulReviewMigration);
    assert.equal((await as(ids.adminA, "select public.shift_review_capability_v3() as ready")).rows[0].ready, true);
    assert.equal((await as(ids.adminA, `select public.shift_review_capability() as ready`)).rows[0].ready, true);

    // Reproduce immutable acknowledgements from before the transfer-response
    // feature, without leaving financial records in the shared test fixture.
    await db.exec("begin");
    try {
      const differenceDevice = '70000000-0000-4000-8000-000000000071';
      const receivedDevice = '70000000-0000-4000-8000-000000000072';
      const differenceShift = '80000000-0000-4000-8000-000000000071';
      const receivedShift = '80000000-0000-4000-8000-000000000072';
      const differenceAllocation = '40000000-0000-4000-8000-000000000071';
      const receivedAllocation = '40000000-0000-4000-8000-000000000072';
      await db.exec(`insert into public.devices(id,company_id,name) values
        ('${differenceDevice}','${companyA}','Legacy difference fixture'),
        ('${receivedDevice}','${companyA}','Legacy received fixture')`);
      await db.exec(`insert into public.device_shifts(id,company_id,device_id,cashier_id,business_date,period,status,assigned_by) values
        ('${differenceShift}','${companyA}','${differenceDevice}','${ids.cashierA2}','2026-11-14','morning','open','${ids.adminA}'),
        ('${receivedShift}','${companyA}','${receivedDevice}','${ids.cashierA2}','2026-11-14','morning','open','${ids.adminA}')`);
      await as(ids.confirmerA, `insert into public.allocations(id,company_id,cashier_id,business_date,balance_type_id,amount,created_by,device_shift_id) values
        ('${differenceAllocation}','${companyA}','${ids.cashierA2}','2026-11-14','${flowType}',1,'${ids.confirmerA}','${differenceShift}'),
        ('${receivedAllocation}','${companyA}','${ids.cashierA2}','2026-11-14','${flowType}',1,'${ids.confirmerA}','${receivedShift}')`);
      await db.exec(`insert into public.acknowledgements(company_id,allocation_id,cashier_id,status,note) values
        ('${companyA}','${differenceAllocation}','${ids.cashierA2}','difference','Legacy short receipt'),
        ('${companyA}','${receivedAllocation}','${ids.cashierA2}','received','Legacy confirmed receipt')`);

      await db.exec('savepoint before_closing');
      await assert.rejects(db.query(`update public.device_shifts set status='closing_review' where id='${differenceShift}'`), /pending or disputed transfers/);
      await db.exec('rollback to savepoint before_closing');
      // Model a shift already in review before this guard was installed.
      await db.exec(`alter table public.device_shifts disable trigger guard_shift_pending_receipts;
        update public.device_shifts set status='closing_review' where id='${differenceShift}';
        alter table public.device_shifts enable trigger guard_shift_pending_receipts`);
      await db.exec('savepoint before_approval');
      await assert.rejects(db.query(`update public.device_shifts set status='closed' where id='${differenceShift}'`), /pending or disputed transfers/);
      await db.exec('rollback to savepoint before_approval');
      await db.exec(`update public.device_shifts set status='closing_review' where id='${receivedShift}';
        update public.device_shifts set status='closed' where id='${receivedShift}'`);
      assert.equal((await db.query(`select status from public.device_shifts where id='${receivedShift}'`)).rows[0].status, 'closed');
    } finally {
      await db.exec('rollback');
    }

    const reportAndClosing = JSON.stringify(openingTypes.map(({ id }) => ({ balance_type_id: id, reported_amount: '7.00', closing_amount: '5.50' })));
    await assert.rejects(as(ids.cashierA2, `select public.submit_device_shift('${laterMorning}',null,'')`), /every balance type/);
    assert.equal((await as(ids.adminA, `select status from public.device_shifts where id='${laterMorning}'`)).rows[0].status, 'open');
    assert.equal((await as(ids.adminA, `select count(*)::int as total from public.device_shift_reports where shift_id='${laterMorning}'`)).rows[0].total, 0);
    await assert.rejects(as(ids.cashierA2, `select public.submit_device_shift('${laterMorning}','[]'::jsonb,'')`), /every balance type/);
    await assert.rejects(as(ids.cashierA, `select public.submit_device_shift('${laterMorning}','${reportAndClosing}'::jsonb,'')`));
    const qaFunding = '30000000-0000-4000-8000-000000000077';
    const qaAllocation = '40000000-0000-4000-8000-000000000077';
    await as(ids.adminA, `insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,reference,notes,created_by) values ('${qaFunding}','${companyA}','${ids.confirmerA}','${flowType}','2026-11-13',1,'QA-TEST-20261218-01','No funds sent','${ids.adminA}')`);
    await as(ids.confirmerA, `select public.transfer_answer('funding','${qaFunding}',1,'confirmed','')`);
    await as(ids.confirmerA, `insert into public.allocations(id,company_id,cashier_id,balance_type_id,business_date,amount,reference,notes,created_by,device_shift_id) values ('${qaAllocation}','${companyA}','${ids.cashierA2}','${flowType}','2026-11-13',1,'QA-TEST-20261218-01-A','No funds sent','${ids.confirmerA}','${laterMorning}')`);
    await assert.rejects(as(ids.cashierA2, `select public.submit_device_shift('${laterMorning}','${reportAndClosing}'::jsonb,'')`), /pending or disputed transfers/);
    assert.equal((await as(ids.adminA, `select count(*)::int as total from public.device_shift_reports where shift_id='${laterMorning}'`)).rows[0].total, 0);
    await as(ids.cashierA2, `select public.transfer_answer('allocation','${qaAllocation}',1,'confirmed','')`);
    const operationalBeforeExclusion = await available();
    await assert.rejects(as(ids.confirmerA, `select public.set_reconciliation_exclusion('funding','${qaFunding}',true,'QA test')`));
    await assert.rejects(as(ids.adminB, `select public.set_reconciliation_exclusion('funding','${qaFunding}',true,'QA test')`));
    await assert.rejects(as(ids.adminA, `select public.set_reconciliation_exclusion('funding','${qaFunding}',true,'')`));
    await as(ids.adminA, `select public.set_reconciliation_exclusion('funding','${qaFunding}',true,'QA test; no funds sent')`);
    await as(ids.adminA, `select public.set_reconciliation_exclusion('allocation','${qaAllocation}',true,'QA test; no funds sent')`);
    assert.equal((await as(ids.adminA, `select has_exclusions from public.shift_exclusion_status(array['${laterMorning}'::uuid])`)).rows[0].has_exclusions, true);
    assert.equal((await as(ids.adminB, `select * from public.shift_exclusion_status(array['${laterMorning}'::uuid])`)).rows.length, 0);
    await assert.rejects(as(ids.cashierA2, `select * from public.shift_exclusion_status(array['${laterMorning}'::uuid])`), /Not allowed/);
    assert.equal(await available(), operationalBeforeExclusion);
    const operationalDay = (await as(ids.adminA, `select * from public.admin_confirmer_balances('2026-11-13') where balance_type_id='${flowType}'`)).rows[0];
    const cleanDay = (await as(ids.adminA, `select * from public.reconciliation_confirmer_balances('2026-11-13') where balance_type_id='${flowType}'`)).rows[0];
    assert.equal(operationalDay.received, '1.00');
    assert.equal(operationalDay.allocated, '1.00');
    assert.equal(cleanDay.received, '0');
    assert.equal(cleanDay.allocated, '0');
    assert.equal((await as(ids.adminA, `select count(*)::int as total from public.reconciliation_exclusion_events where target_id in ('${qaFunding}','${qaAllocation}')`)).rows[0].total, 2);
    assert.equal((await as(ids.adminB, `select count(*)::int as total from public.reconciliation_exclusion_events`)).rows[0].total, 0);
    assert.equal((await as(ids.cashierA2, `select count(*)::int as total from public.reconciliation_exclusion_events`)).rows[0].total, 0);
    await assert.rejects(as(ids.cashierA2, `select * from public.reconciliation_confirmer_balances('2026-11-13')`), /Not allowed/);
    await assert.rejects(as(ids.adminA, `select public.set_reconciliation_exclusion('funding','${qaFunding}',true,'Duplicate')`), /already has this/);
    await assert.rejects(as(ids.adminA, `update public.reconciliation_exclusion_events set reason='Changed'`));
    await as(ids.adminA, `select public.set_reconciliation_exclusion('funding','${qaFunding}',false,'Restore for review')`);
    assert.equal((await as(ids.adminA, `select received from public.reconciliation_confirmer_balances('2026-11-13') where balance_type_id='${flowType}'`)).rows[0].received, '1.00');
    const operationalNext = (await as(ids.adminA, `select opening::numeric from public.admin_confirmer_balances('2026-11-14') where balance_type_id='${flowType}'`)).rows[0].opening;
    const filteredNext = (await as(ids.adminA, `select opening::numeric from public.reconciliation_confirmer_balances('2026-11-14') where balance_type_id='${flowType}'`)).rows[0].opening;
    assert.equal(Number(filteredNext) - Number(operationalNext), 1);
    await as(ids.adminA, `select public.set_reconciliation_exclusion('funding','${qaFunding}',true,'QA test; no funds sent')`);
    const submittedReport = (await as(ids.cashierA2, `select public.submit_device_shift('${laterMorning}','${reportAndClosing}'::jsonb,'Finished') as id`)).rows[0].id;
    assert.equal((await as(ids.adminA, `select status from public.device_shifts where id='${laterMorning}'`)).rows[0].status, 'closing_review');
    assert.equal((await as(ids.adminA, `select count(*)::int as total from public.device_shift_report_lines where report_id='${submittedReport}' and balance_type_id is not null`)).rows[0].total, openingTypes.length);
    assert.equal((await as(ids.adminA, `select count(*)::int as total from public.device_shift_balances where shift_id='${laterMorning}' and actual_closing=5.50`)).rows[0].total, openingTypes.length);
    await assert.rejects(as(ids.cashierA2, `select public.submit_device_shift('${laterMorning}','${reportAndClosing}'::jsonb,'')`));
    const differenceReviews = Object.fromEntries(openingTypes.map(({ id }) => [id, { opening: '0.00', received: id === flowType ? '1.00' : '0.00', reported: '7.00', expected: id === flowType ? '-6.00' : '-7.00', actual: '5.50', note: 'Count checked for ' + id }]));
    const reviewSql = (reviews, acknowledged = true) => `select public.review_device_shift_v2('${laterMorning}','', '${JSON.stringify(reviews)}'::jsonb,${acknowledged})`;
    await assert.rejects(as(ids.adminA, `select public.review_device_shift('${laterMorning}','Old global note')`), /updated shift review/);
    await assert.rejects(as(ids.cashierA2, reviewSql(differenceReviews)), /Cannot review shift/);
    await assert.rejects(as(ids.adminB, reviewSql(differenceReviews)), /Cannot review shift/);
    await assert.rejects(as(ids.adminA, reviewSql(differenceReviews, false)), /Acknowledge excluded transfers/);
    const incompleteReviews = structuredClone(differenceReviews);
    incompleteReviews[openingTypes[0].id].note = '   ';
    await assert.rejects(as(ids.adminA, reviewSql(incompleteReviews)), /separate review note/);
    for (const weakNote of ['x', 'aaaaaaaaaaaa', '... ... ...', 'too short']) {
      incompleteReviews[openingTypes[0].id].note = weakNote;
      await assert.rejects(as(ids.adminA, reviewSql(incompleteReviews)), /separate review note/);
    }
    const staleReviews = structuredClone(differenceReviews);
    staleReviews[openingTypes[0].id].expected = '0.00';
    await assert.rejects(as(ids.adminA, reviewSql(staleReviews)), /figures changed/);
    const staleComponents = structuredClone(differenceReviews);
    staleComponents[flowType].received = '2.00';
    staleComponents[flowType].reported = '8.00';
    await assert.rejects(as(ids.adminA, reviewSql(staleComponents)), /figures changed/);
    const correctedLine = (await as(ids.adminA, `select id from public.device_shift_report_lines where report_id='${submittedReport}' and balance_type_id='${flowType}'`)).rows[0].id;
    await as(ids.adminA, `select public.correct_device_report_line('${correctedLine}',8,'Test changed figure')`);
    await assert.rejects(as(ids.adminA, reviewSql(differenceReviews)), /figures changed/);
    await as(ids.adminA, `select public.correct_device_report_line('${correctedLine}',7,'Restore test figure')`);
    const missingReviews = structuredClone(differenceReviews);
    delete missingReviews[openingTypes[0].id];
    await assert.rejects(as(ids.adminA, reviewSql(missingReviews)), /every balance type/);
    assert.equal((await as(ids.adminA, `select status from public.device_shifts where id='${laterMorning}'`)).rows[0].status, 'closing_review');
    await as(ids.adminA, reviewSql(differenceReviews));
    assert.equal((await as(ids.adminA, `select status from public.device_shifts where id='${laterMorning}'`)).rows[0].status, 'closed');
    assert.equal((await as(ids.adminA, `select expected_closing::text from public.device_shift_balances where shift_id='${laterMorning}' and balance_type_id='${flowType}'`)).rows[0].expected_closing, '-6.00');
    const savedNotes = (await as(ids.adminA, `select balance_type_id,closing_review_note from public.device_shift_balances where shift_id='${laterMorning}'`)).rows;
    assert.ok(savedNotes.every((row) => row.closing_review_note === differenceReviews[row.balance_type_id].note));
    const auditReview = (await as(ids.adminA, `select details from public.audit_events where subject_id='${laterMorning}' and action='device.shift_reviewed' order by created_at desc limit 1`)).rows[0];
    assert.equal(auditReview.details.balance_reviews[flowType].note, differenceReviews[flowType].note);
    const cashierNotes = (await as(ids.cashierA2, `select balance_type_id,closing_review_note from public.device_shift_balances_app where shift_id='${laterMorning}'`)).rows;
    assert.ok(cashierNotes.some((row) => row.balance_type_id === flowType && row.closing_review_note === differenceReviews[flowType].note));
    assert.equal((await as(ids.cashierA, `select * from public.device_shift_balances_app where shift_id='${laterMorning}'`)).rows.length, 0);
    await as(ids.adminA, `select public.correct_device_report_line('${correctedLine}',8,'Correct after approval')`);
    assert.equal((await as(ids.adminA, `select status from public.device_shifts where id='${laterMorning}'`)).rows[0].status, 'closing_review');
    const reopened = (await as(ids.adminA, `select details from public.audit_events where subject_id='${laterMorning}' and action='device.shift_review_reopened'`)).rows[0];
    assert.ok(reopened.details.previous_review.some((row) => row.balance_type_id === flowType && row.review_note === differenceReviews[flowType].note));
    await assert.rejects(as(ids.adminA, reviewSql(differenceReviews)), /figures changed/);
    const revisedReviews = structuredClone(differenceReviews);
    revisedReviews[flowType].expected = '-7.00';
    revisedReviews[flowType].reported = '8.00';
    revisedReviews[flowType].note = 'Reviewed corrected amount';
    await as(ids.adminA, reviewSql(revisedReviews));
    assert.equal((await as(ids.adminA, `select status from public.device_shifts where id='${laterMorning}'`)).rows[0].status, 'closed');
    const matchingShift = (await as(ids.cashierA2, `select public.ensure_assigned_device_shift('${morningAssignment}','2026-11-14') as id`)).rows[0].id;
    await as(ids.cashierA2, `select public.open_device_shift('${matchingShift}','${zeroOpening}'::jsonb)`);
    const matchingAllocation = '40000000-0000-4000-8000-000000000078';
    await as(ids.confirmerA, `insert into public.allocations(id,company_id,cashier_id,balance_type_id,business_date,amount,created_by,device_shift_id) values ('${matchingAllocation}','${companyA}','${ids.cashierA2}','${flowType}','2026-11-14',1,'${ids.confirmerA}','${matchingShift}')`);
    const matchingLines = JSON.stringify(openingTypes.map(({ id }) => ({ balance_type_id: id, reported_amount: id === flowType ? '1.00' : '0.00', closing_amount: '0.00' })));
    await assert.rejects(as(ids.cashierA2, `select public.submit_device_shift('${matchingShift}','${matchingLines}'::jsonb,'')`), /pending or disputed transfers/);
    await as(ids.cashierA2, `select public.transfer_answer('allocation','${matchingAllocation}',1,'confirmed','')`);
    await as(ids.cashierA2, `select public.submit_device_shift('${matchingShift}','${matchingLines}'::jsonb,'')`);
    const matchingReviews = Object.fromEntries(openingTypes.map(({ id }) => [id, { opening: '0.00', received: id === flowType ? '1.00' : '0.00', reported: id === flowType ? '1.00' : '0.00', expected: '0.00', actual: '0.00', note: '' }]));
    await as(ids.adminA, `select public.review_device_shift_v2('${matchingShift}','', '${JSON.stringify(matchingReviews)}'::jsonb,false)`);
    assert.equal((await as(ids.adminA, `select status from public.device_shifts where id='${matchingShift}'`)).rows[0].status, 'closed');
    assert.equal((await as(ids.adminA, `select count(*)::int as total from public.device_shift_balances where shift_id='${matchingShift}' and expected_closing=actual_closing`)).rows[0].total, openingTypes.length);
    await assert.rejects(as(ids.adminA, `select public.review_device_shift_v2('${nextStandingMorning}','Legacy report checked','${JSON.stringify(matchingReviews)}'::jsonb,false)`), /Reconciliation is unavailable/);
    assert.equal((await as(ids.adminA, `select status from public.device_shifts where id='${nextStandingMorning}'`)).rows[0].status, 'closing_review');
    const ledgerRows = (await as(ids.adminA, `select * from public.admin_confirmer_balances('2026-12-14')`)).rows;
    assert.ok(ledgerRows.some((row) => row.confirmer_id === ids.confirmerA && row.balance_type_id === typeA));
    const legacyReceiptBefore = (await as(ids.adminA, `select received from public.admin_confirmer_balances('2026-12-14') where balance_type_id='${typeA}'`)).rows[0].received;
    assert.notEqual(Number(legacyReceiptBefore), 0);
    await as(ids.adminA, `select public.set_reconciliation_exclusion('funding','${fundingA}',true,'Legacy test')`);
    assert.equal(Number((await as(ids.adminA, `select received from public.reconciliation_confirmer_balances('2026-12-14') where balance_type_id='${typeA}'`)).rows[0].received), 0);
    assert.equal((await as(ids.adminA, `select received from public.admin_confirmer_balances('2026-12-14') where balance_type_id='${typeA}'`)).rows[0].received, legacyReceiptBefore);
    await as(ids.adminA, `select public.set_reconciliation_exclusion('funding','${fundingA}',false,'Restore legacy test')`);
    const dayLedger = (await as(ids.adminA, `select * from public.admin_confirmer_balances('2026-11-06') where balance_type_id='${flowType}'`)).rows[0];
    assert.deepEqual([dayLedger.opening, dayLedger.received, dayLedger.allocated, dayLedger.available], ['87.00', '0', '49.00', '38.00']);
    assert.ok(ledgerRows.every((row) => row.confirmer_id !== ids.confirmerB));
    await assert.rejects(as(ids.cashierA, `select * from public.admin_confirmer_balances('2026-12-14')`), /Not allowed/);

    // A second fully confirmed QA pair remains operational but can be excluded independently.
    const qaFunding2 = '30000000-0000-4000-8000-000000000076';
    const qaAllocation2 = '40000000-0000-4000-8000-000000000076';
    const qaShift2 = (await as(ids.cashierA2, `select public.ensure_assigned_device_shift('${morningAssignment}','2026-11-15') as id`)).rows[0].id;
    await as(ids.cashierA2, `select public.open_device_shift('${qaShift2}','${zeroOpening}'::jsonb)`);
    const beforeFunding2 = Number(await available());
    await as(ids.adminA, `insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,reference,notes,created_by) values ('${qaFunding2}','${companyA}','${ids.confirmerA}','${flowType}','2026-11-15',1,'QA-TEST-20261218-02','No funds sent','${ids.adminA}')`);
    assert.equal(Number(await available()), beforeFunding2);
    await as(ids.confirmerA, `select public.transfer_answer('funding','${qaFunding2}',1,'confirmed','')`);
    assert.equal(Number(await available()), beforeFunding2 + 1);
    await as(ids.confirmerA, `insert into public.allocations(id,company_id,cashier_id,balance_type_id,business_date,amount,reference,notes,created_by,device_shift_id) values ('${qaAllocation2}','${companyA}','${ids.cashierA2}','${flowType}','2026-11-15',1,'QA-TEST-20261218-02-A','No funds sent','${ids.confirmerA}','${qaShift2}')`);
    assert.equal(Number(await available()), beforeFunding2);
    await as(ids.cashierA2, `select public.transfer_answer('allocation','${qaAllocation2}',1,'confirmed','')`);
    assert.equal(Number(await available()), beforeFunding2);
    await assert.rejects(as(ids.cashierA2, `select public.transfer_answer('allocation','${qaAllocation2}',1,'confirmed','')`));
    const ledger2 = async (fn) => (await as(ids.adminA, `select received,allocated from public.${fn}('2026-11-15') where balance_type_id='${flowType}'`)).rows[0];
    assert.deepEqual(await ledger2('admin_confirmer_balances'), { received: '1.00', allocated: '1.00' });
    assert.deepEqual(await ledger2('reconciliation_confirmer_balances'), { received: '1.00', allocated: '1.00' });
    await as(ids.adminA, `select public.set_reconciliation_exclusion('funding','${qaFunding2}',true,'QA test; no funds sent')`);
    await as(ids.adminA, `select public.set_reconciliation_exclusion('allocation','${qaAllocation2}',true,'QA test; no funds sent')`);
    assert.deepEqual(await ledger2('admin_confirmer_balances'), { received: '1.00', allocated: '1.00' });
    assert.deepEqual(await ledger2('reconciliation_confirmer_balances'), { received: '0', allocated: '0' });
    assert.equal(Number(await available()), beforeFunding2);
    assert.equal((await as(ids.adminA, `select count(*)::int as total from public.transfer_responses where funding_id='${qaFunding2}' or allocation_id='${qaAllocation2}'`)).rows[0].total, 2);

    await as(
      ids.platform,
      `select public.set_subscription('${companyA}','expired','2026-01-01','2026-12-13','test')`,
    );
    assert.equal(
      (await as(ids.adminA, "select id from public.fundings_app")).rows.length,
      6,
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
