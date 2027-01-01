import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const id = n => `48000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [company, otherCompany, admin, confirmer, confirmer2, cashier, cashier2, care, care2, outsider, money, money2, device, device2] = Array.from({ length: 14 }, (_, n) => id(n + 1));

test("admin resets clear exactly one report scope and allow a fresh submission", async t => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("./postgres/bootstrap.sql", import.meta.url), "utf8"));
    const dir = new URL("../supabase/migrations/", import.meta.url);
    for (const file of (await readdir(dir)).filter(name => name.endsWith(".sql")).sort()) {
      await db.exec((await readFile(new URL(file, dir), "utf8")).replace("create extension if not exists pgcrypto;", ""));
    }
    await db.exec(`insert into auth.users(id) values ${[admin,confirmer,confirmer2,cashier,cashier2,care,care2,outsider].map(x => `('${x}')`).join(",")};
      insert into public.companies(id,name,contact_email,timezone,subscription_status) values
        ('${company}','Reset test','reset@example.test','UTC','active'),('${otherCompany}','Other','other@example.test','UTC','active');
      insert into public.profiles(id,company_id,full_name,email,role) values
        ('${admin}','${company}','Admin','a@example.test','company_admin'),
        ('${confirmer}','${company}','Confirmer 1','c1@example.test','confirmer'),
        ('${confirmer2}','${company}','Confirmer 2','c2@example.test','confirmer'),
        ('${cashier}','${company}','Cashier 3','k3@example.test','cashier'),
        ('${cashier2}','${company}','Cashier 4','k4@example.test','cashier'),
        ('${care}','${company}','Care 1','s1@example.test','customer_care'),
        ('${care2}','${company}','Care 2','s2@example.test','customer_care'),
        ('${outsider}','${otherCompany}','Other admin','o@example.test','company_admin');
      insert into public.balance_types(id,company_id,name) values ('${money}','${company}','Naira'),('${money2}','${company}','MTN');
      insert into public.devices(id,company_id,name) values ('${device}','${company}','Cashier device 3'),('${device2}','${company}','Cashier device 4');`);
    const as = async (actor, sql, args = [], role = "authenticated") => {
      await db.exec(`set role ${role}; set request.jwt.claim.sub = '${actor ?? ""}'`);
      try { return await db.query(sql, args); }
      finally { await db.exec("reset role; reset request.jwt.claim.sub"); }
    };
    const service = (sql, args) => as(null,sql,args,"service_role");
    const scalar = async (sql, args = []) => Object.values((await db.query(sql,args)).rows[0])[0];
    const today = await scalar("select public.company_business_today($1)::text",[company]);
    const yesterday = await scalar("select ($1::date - 1)::text",[today]);
    const lines = JSON.stringify([money,money2].map(type => ({ balance_type_id:type,opening:"10",received:"20",spent:"5",remaining:"25" })));
    const saveCashier = (actor = cashier, selectedDevice = device, period = "morning", clear = null, input = lines) => service(
      "select public.submit_quick_cashier_report($1,$2,$3,$4,$5::jsonb,$6) as id",[company,actor,selectedDevice,period,input,clear]);
    const saveConfirmer = (actor = confirmer, period = "morning", clear = null, transfers = []) => service(
      "select public.submit_quick_confirmer_report($1,$2,$3,$4::jsonb,$5::jsonb,$6)",[company,actor,period,lines,JSON.stringify(transfers),clear]);
    const saveRemit = (actor, stage, slot, clear = null) => service(
      "select public.submit_quick_remittance($1,$2,$3,$4,10,'Test',$5) as seat",[company,actor,stage,slot,clear]);
    const preview = async (scope, actor = admin) => (await as(actor,"select public.preview_report_clear($1,$2,$3,$4,$5,$6) as preview",scope)).rows[0].preview;
    const clear = async (scope, version, actor = admin) => (await as(actor,"select public.admin_clear_report_records($1,$2,$3,$4,$5,$6,$7) as id",[...scope,version])).rows[0].id;

    const shift = (await saveCashier()).rows[0].id;
    await saveCashier(cashier2,device2);
    await saveCashier(cashier,device,"night");
    await saveConfirmer(confirmer,"morning",null,[{device_id:device,balance_type_id:money,amount:"20"},{device_id:device2,balance_type_id:money,amount:"30"}]);
    await saveConfirmer(confirmer2);
    await saveRemit(care,"customer-care","12pm");
    await saveRemit(care2,"customer-care","12pm");
    await saveRemit(care,"customer-care","5pm");
    await saveRemit(care,"customer-care","5am");
    await saveRemit(confirmer,"telecel","12pm");
    await saveRemit(confirmer,"telecel","5pm");
    await saveRemit(confirmer,"telecel","5am");
    const scope = [today,"morning","cashier",cashier,shift,null];

    await t.test("role, company, and stale popup checks reject without clearing", async () => {
      for (const actor of [cashier,confirmer,care,outsider]) await assert.rejects(preview(scope,actor));
      await assert.rejects(as(cashier,"select public.report_clear_snapshot_internal($1,$2,$3,$4,$5,$6)",scope), /permission denied/);
      await assert.rejects(as(cashier,"select public.submit_quick_cashier_report($1,$2,$3,$4,$5::jsonb,null)",[company,cashier,device,"morning",lines]), /permission denied/);
      const old = await preview(scope);
      // An admin amendment changes the preview; staff duplicates are now rejected.
      await db.query(`insert into public.staff_daily_money_reports(company_id,actor_id,shift_id,period,business_date,balance_type_id,opening,received,spent,remaining)
        select company_id,actor_id,shift_id,period,business_date,balance_type_id,opening,received,spent,remaining
        from public.staff_daily_money_reports where shift_id=$1`,[shift]);
      await assert.rejects(clear(scope,old.version), /Records changed/);
      await assert.rejects(clear(scope,null));
      assert.equal(await scalar("select count(*)::int from public.admin_report_clears"),0);
      await assert.rejects(db.query("delete from public.staff_daily_money_reports where shift_id=$1",[shift]), /immutable/);
    });

    await t.test("cashier name, every money type, review markers and linked transfers clear together", async () => {
      const allocation = await scalar("select id from public.allocations where device_shift_id=$1",[shift]);
      await db.query("insert into public.allocation_requests(company_id,actor_id,request_id,payload,allocation_id) values ($1,$2,$3,'{}',$4)",[company,confirmer,id(90),allocation]);
      await db.query("insert into public.reconciliation_exclusion_events(company_id,target_kind,target_id,excluded,reason,actor_id) values ($1,'allocation',$2,true,'Test exclusion',$3)",[company,allocation,admin]);
      const oldReport = await scalar("insert into public.device_shift_reports(company_id,shift_id,submitted_by) values ($1,$2,$3) returning id",[company,shift,cashier]);
      const oldLine = await scalar("insert into public.device_shift_report_lines(company_id,report_id,label,amount) values ($1,$2,'MTN',5) returning id",[company,oldReport]);
      await db.query("insert into public.device_report_corrections(company_id,line_id,previous_amount,corrected_amount,reason,author_id) values ($1,$2,5,4,'Correction',$3)",[company,oldLine,admin]);
      await as(admin,"select public.admin_toggle_report_strikethrough($1,'morning','cashier',$2,$3,$4,true)",[today,cashier,shift,money]);
      await as(admin,"select public.admin_accept_report_difference($1,'morning','cashier',$2,$3,$4)",[today,cashier,shift,money]);
      const laterShift = (await db.query("select to_jsonb(s) as row from public.device_shifts s where device_id=$1 and period='night'",[device])).rows[0].row;
      const untouched = (await db.query("select jsonb_agg(to_jsonb(r) order by id) as rows from public.staff_daily_money_reports r where shift_id is distinct from $1",[shift])).rows[0].rows;
      const review = await preview(scope);
      assert.equal(review.counts.device_shift_balances,2);
      assert.equal(review.counts.allocations,1);
      assert.equal(review.counts.allocation_requests,1);
      assert.equal(review.counts.reconciliation_exclusion_events,1);
      const reset = await clear(scope,review.version);
      assert.deepEqual((await db.query("select cashier_id,status,started_at,ended_at from public.device_shifts where id=$1",[shift])).rows[0],{cashier_id:null,status:"assigned",started_at:null,ended_at:null});
      for (const table of ["staff_daily_money_reports","device_shift_balances","cashier_wallet_entries","accepted_report_differences","struck_report_rows"]) {
        assert.equal(await scalar(`select count(*)::int from public.${table} where shift_id=$1`,[shift]),0,table);
      }
      assert.equal(await scalar("select count(*)::int from public.allocations where device_shift_id=$1",[shift]),0);
      assert.equal(await scalar("select count(*)::int from public.device_shift_reports where shift_id=$1",[shift]),0);
      assert.equal(await scalar("select count(*)::int from public.allocation_requests where allocation_id=$1",[allocation]),0);
      assert.equal(await scalar("select count(*)::int from public.reconciliation_exclusion_events where target_id=$1",[allocation]),0);
      assert.equal((await as(admin,"select * from public.staff_daily_money_summary($1,$2)",[today,shift])).rows.length,0);
      assert.equal((await as(admin,"select * from public.simple_cashier_wallet_summary($1,$2)",[today,shift])).rows.length,0);
      assert.deepEqual((await db.query("select to_jsonb(s) as row from public.device_shifts s where device_id=$1 and period='night'",[device])).rows[0].row,laterShift);
      assert.deepEqual((await db.query("select jsonb_agg(to_jsonb(r) order by id) as rows from public.staff_daily_money_reports r where shift_id is distinct from $1",[shift])).rows[0].rows,untouched);
      assert.equal(await scalar("select jsonb_array_length(snapshot->'staff_daily_money_reports')::int from public.admin_report_clears where id=$1",[reset]),4);
      // Old archive tokens cannot be reused in another transaction to bypass immutability.
      await db.query("select set_config('app.report_clear_id',$1,false)",[reset]);
      await db.exec(`set request.jwt.claim.sub = '${admin}'`);
      await assert.rejects(db.query("delete from public.staff_daily_money_reports where actor_id=$1",[confirmer]),/immutable/);
      await db.exec("reset request.jwt.claim.sub");
      await saveCashier(cashier2,device,"morning",reset);
      assert.equal(await scalar("select cashier_id from public.device_shifts where id=$1",[shift]),cashier2);
      assert.equal(await scalar("select count(*)::int from public.staff_daily_money_reports where shift_id=$1",[shift]),2);
      await assert.rejects(saveCashier(cashier,device2,"morning",reset),/Choose the device/);
      await assert.rejects(saveCashier(cashier,device,"night",reset),/Invalid resubmission link/);
    });

    await t.test("confirmer reset clears only their chosen shift and transfers", async () => {
      await saveConfirmer(confirmer,"night");
      const funding = await scalar("insert into public.fundings(company_id,confirmer_id,balance_type_id,business_date,period,amount,created_by) values ($1,$2,$3,$4,'morning',100,$5) returning id",[company,confirmer,money,today,admin]);
      await db.query("insert into public.funding_requests(company_id,actor_id,request_id,payload,funding_id) values ($1,$2,$3,'{}',$4)",[company,admin,id(91),funding]);
      const receipt = await scalar("insert into public.receipts(company_id,funding_id,balance_type_id,business_date,amount,created_by) values ($1,$2,$4,$5,100,$3) returning id",[company,funding,confirmer,money,today]);
      const selected = [today,"morning","confirmer",confirmer,null,null];
      const p = await preview(selected);
      assert.equal(p.counts.funding_requests,1);
      assert.equal(p.counts.receipts,1);
      // Any failure rolls back the reset and its archive together.
      await db.exec(`create function public.fail_clear_test() returns trigger language plpgsql as $$ begin if new.action = 'admin.report_cleared' then raise exception 'Simulated audit failure'; end if; return new; end $$;
        create trigger fail_clear_test before insert on public.audit_events for each row execute function public.fail_clear_test();`);
      await assert.rejects(clear(selected,p.version),/Simulated audit failure/);
      assert.equal(await scalar("select count(*)::int from public.fundings where id=$1",[funding]),1);
      assert.equal(await scalar("select count(*)::int from public.admin_report_clears"),1);
      await db.exec("drop trigger fail_clear_test on public.audit_events; drop function public.fail_clear_test()");
      const reset = await clear(selected,p.version);
      assert.equal(await scalar("select count(*)::int from public.receipts where id=$1",[receipt]),0);
      assert.equal(await scalar("select count(*)::int from public.fundings where confirmer_id=$1 and business_date=$2 and period='morning'",[confirmer,today]),0);
      assert.equal(await scalar("select count(*)::int from public.staff_daily_money_reports where actor_id=$1 and period='morning'",[confirmer]),0);
      assert.equal(await scalar("select count(*)::int from public.staff_daily_money_reports where actor_id=$1 and period='night'",[confirmer]),2);
      assert.equal(await scalar("select count(*)::int from public.staff_daily_money_reports where actor_id=$1",[confirmer2]),2);
      assert.equal(await scalar("select count(*)::int from public.allocations where created_by=$1 and business_date=$2",[confirmer,today]),0);
      assert.equal(await scalar("select count(*)::int from public.boss_remittance_reports where actor_id=$1",[confirmer]),3);
      await saveConfirmer(confirmer,"morning",reset);
      assert.equal(await scalar("select count(*)::int from public.staff_daily_money_reports where actor_id=$1 and period='morning'",[confirmer]),2);
    });

    await t.test("customer care and Telecel free selected names and time seats only", async () => {
      for (const [stage,actor] of [["customer-care",care],["telecel",confirmer]]) {
        const selected = [today,"morning",stage,actor,null,1];
        const reset = await clear(selected,(await preview(selected)).version);
        assert.equal(await scalar("select count(*)::int from public.boss_remittance_reports where actor_id=$1 and business_date=$2 and period='morning' and slot_seat=1",[actor,today]),0);
        assert.equal(await scalar("select count(*)::int from public.boss_remittance_reports where actor_id=$1 and period='night'",[actor]),1);
        if (stage === "customer-care") await assert.rejects(saveRemit(care2,stage,"12pm",reset),/another staff tab/);
        await saveRemit(actor,stage,"12pm",reset);
        await saveRemit(actor,stage,"5pm",reset);
        await assert.rejects(saveRemit(actor,stage,"5am",reset),/Invalid resubmission link/);
      }
      assert.equal(await scalar("select count(*)::int from public.boss_remittance_reports where actor_id=$1 and slot_seat=2",[care2]),1);
    });

    await t.test("past date reset link submits to the cleared day, with transaction rollback on an invalid line", async () => {
      const historicalShift = id(80);
      await db.query("insert into public.device_shifts(id,company_id,device_id,cashier_id,business_date,period,status,assigned_by) values ($1,$2,$3,$4,$5,'morning','finished',$4)",[historicalShift,company,device,cashier,yesterday]);
      await db.query("insert into public.staff_daily_money_reports(company_id,actor_id,shift_id,business_date,period,balance_type_id,opening,received,spent,remaining) values ($1,$2,$3,$4,'morning',$5,0,10,5,5)",[company,cashier,historicalShift,yesterday,money]);
      const selected = [yesterday,"morning","cashier",cashier,historicalShift,null];
      const reset = await clear(selected,(await preview(selected)).version);
      const invalid = JSON.parse(lines); invalid[1].remaining = "-1";
      await assert.rejects(saveCashier(cashier,device,"morning",reset,JSON.stringify(invalid)));
      assert.equal(await scalar("select count(*)::int from public.staff_daily_money_reports where shift_id=$1",[historicalShift]),0);
      assert.equal(await scalar("select cashier_id from public.device_shifts where id=$1",[historicalShift]),null);
      await saveCashier(cashier,device,"morning",reset);
      assert.equal(await scalar("select count(*)::int from public.staff_daily_money_reports where shift_id=$1 and business_date=$2",[historicalShift,yesterday]),2);
      assert.equal(await scalar("select count(*)::int from public.audit_events where action='admin.report_cleared'"),5);
      await assert.rejects(db.exec("delete from public.admin_report_clears"),/Activity history cannot be changed/);
    });
  } finally { await db.close(); }
});
