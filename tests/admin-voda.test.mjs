import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const id = n => `50000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const [company, otherCompany, admin, confirmer, cashier, outsider, voda, naira, device, device2] = Array.from({length:10},(_,n) => id(n+1));

test("temporary Voda routing records admin totals at the cashier device shift", async t => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("./postgres/bootstrap.sql",import.meta.url),"utf8"));
    const dir = new URL("../supabase/migrations/",import.meta.url);
    for(const file of (await readdir(dir)).filter(name => name.endsWith(".sql") && !name.includes("050_")).sort()) {
      await db.exec((await readFile(new URL(file,dir),"utf8")).replace("create extension if not exists pgcrypto;",""));
    }
    await db.exec(`insert into auth.users(id) values ${[admin,confirmer,cashier,outsider].map(x => `('${x}')`).join(",")};
      insert into public.companies(id,name,contact_email,timezone,subscription_status) values
        ('${company}','Voda','voda@example.test','UTC','active'),('${otherCompany}','Other','other@example.test','UTC','active');
      insert into public.profiles(id,company_id,full_name,email,role) values
        ('${admin}','${company}','Admin','a@example.test','company_admin'),
        ('${confirmer}','${company}','Confirmer','c@example.test','confirmer'),
        ('${cashier}','${company}','Cashier','k@example.test','cashier'),
        ('${outsider}','${otherCompany}','Other Admin','o@example.test','company_admin');
      insert into public.balance_types(id,company_id,name) values ('${voda}','${company}','Voda'),('${naira}','${company}','Naira');
      insert into public.devices(id,company_id,name) values ('${device}','${company}','Device 1'),('${device2}','${company}','Device 2');`);
    const scalar = async(sql,args=[]) => Object.values((await db.query(sql,args)).rows[0])[0];
    const as = async(actor,sql,args=[],role="authenticated") => {
      await db.exec(`set role ${role}; set request.jwt.claim.sub='${actor ?? ""}'`);
      try { return await db.query(sql,args); }
      finally { await db.exec("reset role; reset request.jwt.claim.sub"); }
    };
    const today = await scalar("select public.company_business_today($1)::text",[company]);
    const past = await scalar("select ($1::date-2)::text",[today]);
    const future = await scalar("select ($1::date+1)::text",[today]);
    const legacyShift = await scalar("insert into public.device_shifts(company_id,device_id,cashier_id,business_date,period,status,assigned_by) values ($1,$2,$3,$4,'morning','assigned',$5) returning id",[company,device,cashier,today,admin]);
    const legacy = await scalar("insert into public.allocations(company_id,cashier_id,business_date,device_shift_id,balance_type_id,amount,created_by) values ($1,$2,$3,$4,$5,20,$6) returning id",[company,cashier,today,legacyShift,voda,confirmer]);
    await db.exec(await readFile(new URL("202701010050_admin_voda_to_cashiers.sql",dir),"utf8"));
    const save = (amount,expected,selectedDevice=device,period="morning",day=today,actor=admin,type=voda) => as(actor,
      "select public.admin_set_voda_sent($1,$2,$3,$4,$5,$6) as id",[selectedDevice,period,day,type,amount,expected]);
    const reportLines = types => JSON.stringify(types.map(balance_type_id => ({balance_type_id,opening:"0",received:"0",spent:"0",remaining:"0"})));
    const total = shift => scalar(`select coalesce(sum(coalesce((select c.corrected_amount from public.corrections c where c.target_kind='allocation' and c.target_id=a.id order by created_at desc,id desc limit 1),a.amount)),0)::text from public.allocations a where device_shift_id=$1 and balance_type_id=$2`,[shift,voda]);

    await t.test("migration keeps historical Voda and pauses only confirmer entry",async () => {
      assert.deepEqual((await db.query("select active,confirmer_enabled from public.balance_types where id=$1",[voda])).rows[0],{active:true,confirmer_enabled:false});
      assert.equal(await scalar("select confirmer_enabled from public.balance_types where id=$1",[naira]),true);
      assert.equal(await scalar("select created_by from public.allocations where id=$1",[legacy]),confirmer);
      assert.equal(await scalar("select amount::text from public.allocations where id=$1",[legacy]),"20.00");
      await as(null,"select public.submit_quick_confirmer_report($1,$2,'morning',$3::jsonb,'[]',null,$4)",[company,confirmer,reportLines([naira]),today],"service_role");
      assert.equal(await scalar("select count(*)::int from public.staff_daily_money_reports where actor_id=$1",[confirmer]),1);
      await assert.rejects(as(null,"select public.submit_quick_confirmer_report($1,$2,'night',$3::jsonb,'[]',null,$4)",[company,confirmer,reportLines([naira,voda]),today],"service_role"),/active money types/);
      await assert.rejects(as(confirmer,"select public.record_device_allocation($1,$2,'morning',$3,$4,5)",[id(40),device,today,voda]),/currently recorded by admin/);
      await assert.rejects(as(confirmer,"select public.record_staff_daily_money($1,null,$2,0,0,'night',null,0)",[today,voda]),/currently recorded by admin/);
    });

    await t.test("save sets a total; retries, increases and audited reductions never double count",async () => {
      await save("50","0");
      assert.equal(await total(legacyShift),"70.00");
      const count = await scalar("select count(*)::int from public.allocations");
      await save("50","0");
      assert.equal(await scalar("select count(*)::int from public.allocations"),count);
      await save("80","50");
      assert.equal(await total(legacyShift),"100.00");
      await assert.rejects(save("90","50"),/records changed/);
      assert.equal(await total(legacyShift),"100.00");
      await save("30","80");
      assert.equal(await total(legacyShift),"50.00");
      assert.ok(await scalar("select count(*)::int from public.corrections where author_id=$1",[admin]));
      assert.equal(await scalar("select count(*)::int from public.audit_events where action='admin.voda_sent'"),3);
      assert.equal(await scalar("select amount::text from public.allocations where id=$1",[legacy]),"20.00");
      await save("0","30");
      assert.equal(await total(legacyShift),"20.00");
    });

    await t.test("cashier can submit all types after admin sends, with the expected received total",async () => {
      const selectedShift = (await save("40","0",device2)).rows[0].id;
      assert.equal(await scalar("select cashier_id from public.device_shifts where id=$1",[selectedShift]),null);
      const lines=JSON.parse(reportLines([naira,voda])); lines[1].received="40"; lines[1].remaining="40";
      await as(null,"select public.submit_quick_cashier_report($1,$2,$3,'morning',$4::jsonb,null,$5)",[company,cashier,device2,JSON.stringify(lines),today],"service_role");
      assert.equal(await scalar("select cashier_id from public.device_shifts where id=$1",[selectedShift]),cashier);
      const received = (await as(admin,"select received from public.simple_cashier_wallet_summary($1,$2) where balance_type_id=$3",[today,selectedShift,voda])).rows[0].received;
      assert.equal(received,"40.00");
      assert.equal(await scalar("select count(*)::int from public.staff_daily_money_reports where shift_id=$1",[selectedShift]),2);
      // Admin table edits that increase Voda also attribute the extra transfer to admin.
      await as(admin,"select public.admin_edit_staff_report($1,'morning',$2,$3,$4,0,45,45,0,45)",[today,cashier,selectedShift,voda]);
      assert.equal(await total(selectedShift),"45.00");
      assert.equal(await scalar("select created_by from public.allocations where device_shift_id=$1 order by created_at desc,id desc limit 1",[selectedShift]),admin);
    });

    await t.test("date, device and shift scopes, admin permission and input checks",async () => {
      await save("9","0",device,"night");
      await save("8","0",device,"morning",past);
      assert.equal(await total(legacyShift),"20.00");
      for(const actor of [confirmer,cashier,outsider]) await assert.rejects(save("1","0",device2,"night",today,actor));
      for(const bad of ["-1","1.001","NaN","Infinity"]) await assert.rejects(save(bad,"0",device2,"night"),/valid amounts/);
      await assert.rejects(save("1","0",device2,"night",future),/Invalid report selection/);
      await assert.rejects(save("1","0",device2,"night",today,admin,naira),/Voda money type/);
    });

    await t.test("a failed save rolls back and cashier clearing removes admin Voda with its audit snapshot",async () => {
      await db.exec(`create function public.fail_voda_test() returns trigger language plpgsql as $$ begin if new.action='admin.voda_sent' then raise exception 'Audit failed'; end if; return new; end $$;
        create trigger fail_voda_test before insert on public.audit_events for each row execute function public.fail_voda_test();`);
      await assert.rejects(save("2","0",device2,"night"),/Audit failed/);
      assert.equal(await scalar("select count(*)::int from public.device_shifts where device_id=$1 and business_date=$2 and period='night'",[device2,today]),0);
      await db.exec("drop trigger fail_voda_test on public.audit_events; drop function public.fail_voda_test()");
      const selectedShift=await scalar("select id from public.device_shifts where device_id=$1 and business_date=$2 and period='morning'",[device2,today]);
      const scope=[today,"morning","cashier",cashier,selectedShift,null];
      const preview=(await as(admin,"select public.preview_report_clear($1,$2,$3,$4,$5,$6) as p",scope)).rows[0].p;
      const cleared=(await as(admin,"select public.admin_clear_report_records($1,$2,$3,$4,$5,$6,$7) as id",[...scope,preview.version])).rows[0].id;
      assert.equal(await total(selectedShift),"0");
      assert.equal(await scalar("select jsonb_array_length(snapshot->'allocations')::int from public.admin_report_clears where id=$1",[cleared]),2);
      await save("10","0",device2);
      assert.equal(await total(selectedShift),"10.00");
    });

    await t.test("routing can be restored and new Voda money types inherit the temporary setting",async () => {
      const newType=id(80);
      await db.query("insert into public.balance_types(id,company_id,name) values ($1,$2,' Vodafone ')",[newType,otherCompany]);
      assert.equal(await scalar("select confirmer_enabled from public.balance_types where id=$1",[newType]),false);
      await db.query("update public.balance_types set confirmer_enabled=true where id=$1",[voda]);
      await as(null,"select public.submit_quick_confirmer_report($1,$2,'night',$3::jsonb,'[]',null,$4)",[company,confirmer,reportLines([naira,voda]),today],"service_role");
      assert.equal(await scalar("select count(*)::int from public.staff_daily_money_reports where actor_id=$1 and period='night'",[confirmer]),2);
      await assert.rejects(save("3","9",device,"night"),/Voda money type/);
    });
  } finally { await db.close(); }
});
