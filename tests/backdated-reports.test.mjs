import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const id = n => `49000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [company, otherCompany, admin, cashier, cashier2, confirmer, confirmer2, care, care2, care3, money, device, device2] = Array.from({ length: 13 }, (_, n) => id(n + 1));

test("dated staff submissions fill gaps once and preserve other dates and shifts", async t => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("./postgres/bootstrap.sql", import.meta.url), "utf8"));
    const dir = new URL("../supabase/migrations/", import.meta.url);
    for (const file of (await readdir(dir)).filter(name => name.endsWith(".sql")).sort()) {
      await db.exec((await readFile(new URL(file, dir), "utf8")).replace("create extension if not exists pgcrypto;", ""));
    }
    await db.exec(`insert into auth.users(id) values ${[admin,cashier,cashier2,confirmer,confirmer2,care,care2,care3].map(x => `('${x}')`).join(",")};
      insert into public.companies(id,name,contact_email,timezone,subscription_status) values
        ('${company}','Dates','dates@example.test','Africa/Lagos','active'),('${otherCompany}','Other','other@example.test','UTC','active');
      insert into public.profiles(id,company_id,full_name,email,role) values
        ('${admin}','${company}','Admin','admin@example.test','company_admin'),
        ('${cashier}','${company}','Cashier 1','cashier1@example.test','cashier'),
        ('${cashier2}','${company}','Cashier 2','cashier2@example.test','cashier'),
        ('${confirmer}','${company}','Confirmer 1','confirmer1@example.test','confirmer'),
        ('${confirmer2}','${company}','Confirmer 2','confirmer2@example.test','confirmer'),
        ('${care}','${company}','Care 1','care1@example.test','customer_care'),
        ('${care2}','${company}','Care 2','care2@example.test','customer_care'),
        ('${care3}','${company}','Care 3','care3@example.test','customer_care');
      insert into public.balance_types(id,company_id,name) values ('${money}','${company}','MTN');
      insert into public.devices(id,company_id,name) values ('${device}','${company}','Device 1'),('${device2}','${company}','Device 2');`);
    const scalar = async (sql,args=[]) => Object.values((await db.query(sql,args)).rows[0])[0];
    const as = async (role,actor,sql,args=[]) => {
      await db.exec(`set role ${role}; set request.jwt.claim.sub = '${actor ?? ""}'`);
      try { return await db.query(sql,args); }
      finally { await db.exec("reset role; reset request.jwt.claim.sub"); }
    };
    const service = (sql,args) => as("service_role",null,sql,args);
    const today = await scalar("select public.company_business_today($1)::text",[company]);
    const day = offset => scalar("select ($1::date + $2::int)::text",[today,offset]);
    const past = await day(-2), earlier = await day(-3), future = await day(1);
    const lines = JSON.stringify([{balance_type_id:money,opening:"0",received:"0",spent:"0",remaining:"0"}]);
    const cash = (date,period="morning",actor=cashier,selectedDevice=device,clear=null,input=lines) => service(
      "select public.submit_quick_cashier_report($1,$2,$3,$4,$5::jsonb,$6,$7::date) as id",[company,actor,selectedDevice,period,input,clear,date]);
    const confirm = (date,period="morning",actor=confirmer,transfers=[]) => service(
      "select public.submit_quick_confirmer_report($1,$2,$3,$4::jsonb,$5::jsonb,null,$6::date)",[company,actor,period,lines,JSON.stringify(transfers),date]);
    const remit = (date,actor=care,slot="12pm",stage="customer-care") => service(
      "select public.submit_quick_remittance($1,$2,$3,$4,0,'',null,$5::date) as seat",[company,actor,stage,slot,date]);
    const countReports = () => scalar("select count(*)::int from public.staff_daily_money_reports");

    await t.test("cashier device/day/shift is submitted only once, even with zero amounts", async () => {
      await cash(earlier);
      const todayShift = (await cash(today)).rows[0].id;
      const laterBefore = await scalar("select to_jsonb(s) from public.device_shifts s where id=$1",[todayShift]);
      const pastShift = (await cash(past)).rows[0].id;
      assert.equal(await scalar("select business_date::text from public.device_shifts where id=$1",[pastShift]),past);
      assert.equal(await scalar("select previous_shift_id from public.device_shifts where id=$1",[pastShift]),null);
      assert.deepEqual(await scalar("select to_jsonb(s) from public.device_shifts s where id=$1",[todayShift]),laterBefore);
      const before = await countReports();
      for (const actor of [cashier,cashier2]) await assert.rejects(cash(past,"morning",actor),/already has a report/);
      assert.equal(await countReports(),before);
      await cash(past,"night");
      await cash(past,"morning",cashier2,device2);
      // Callers without the optional date also receive duplicate protection.
      await assert.rejects(service("select public.submit_quick_cashier_report($1,$2,$3,'morning',$4::jsonb,null)",[company,cashier,device,lines]),/already has a report/);
    });

    await t.test("confirmer duplicates are scoped to the person, date and shift", async () => {
      const transfers = [{device_id:device,balance_type_id:money,amount:"5"}];
      await confirm(past,"morning",confirmer,transfers);
      const before = await countReports();
      await assert.rejects(confirm(past,"morning",confirmer,transfers),/already submitted/);
      assert.equal(await countReports(),before);
      assert.equal(await scalar("select count(*)::int from public.allocations where created_by=$1 and business_date=$2",[confirmer,past]),1);
      await confirm(past,"night");
      await confirm(today);
      await confirm(past,"morning",confirmer2);
      // A missing earlier device shift can also be created by a dated transfer.
      await confirm(earlier,"night",confirmer2,[{device_id:device2,balance_type_id:money,amount:"6"}]);
      assert.equal(await scalar("select count(*)::int from public.allocations where business_date=$1",[earlier]),1);
    });

    await t.test("customer care allows two people per time, and Telecel allows one", async () => {
      assert.equal((await remit(past)).rows[0].seat,1);
      await assert.rejects(remit(past),/already submitted/);
      assert.equal((await remit(past,care2)).rows[0].seat,2);
      await assert.rejects(remit(past,care3),/already been submitted/);
      await remit(today);
      await remit(past,care,"5pm");
      await remit(past,care,"5am");
      await remit(past,confirmer,"12pm","telecel");
      await assert.rejects(remit(past,confirmer,"12pm","telecel"),/already submitted/);
      await assert.rejects(remit(past,confirmer2,"12pm","telecel"),/already been submitted/);
      await remit(past,confirmer,"5am","telecel");
    });

    await t.test("future dates, cross-company staff and direct staff RPC calls are rejected", async () => {
      const before = await countReports();
      for (const save of [() => cash(future),() => confirm(future),() => remit(future)]) {
        await assert.rejects(save(),/today or earlier/);
      }
      await assert.rejects(service("select public.submit_quick_cashier_report($1,$2,$3,'morning',$4::jsonb,null,$5::date)",[otherCompany,cashier,device,lines,past]),/Invalid report selection/);
      await assert.rejects(as("authenticated",cashier,"select public.submit_quick_cashier_report($1,$2,$3,'morning',$4::jsonb,null,$5::date)",[company,cashier,device,lines,past]),/permission denied/);
      await assert.rejects(as("authenticated",cashier,"select public.quick_report_date_internal($1,'cashier','morning',$2,null,null,$3::date)",[company,device,past]),/permission denied/);
      assert.equal(await countReports(),before);
    });

    await t.test("admin clearing a past report allows exactly one resubmission", async () => {
      const shift = await scalar("select id from public.device_shifts where company_id=$1 and device_id=$2 and business_date=$3 and period='morning'",[company,device,past]);
      const scope = [past,"morning","cashier",cashier,shift,null];
      const preview = (await as("authenticated",admin,"select public.preview_report_clear($1,$2,$3,$4,$5,$6) as p",scope)).rows[0].p;
      const clear = (await as("authenticated",admin,"select public.admin_clear_report_records($1,$2,$3,$4,$5,$6,$7) as id",[...scope,preview.version])).rows[0].id;
      await assert.rejects(cash(today,"morning",cashier,device,clear),/date from the cleared report/);
      const invalid = JSON.parse(lines); invalid[0].remaining = "-1";
      await assert.rejects(cash(past,"morning",cashier,device,clear,JSON.stringify(invalid)));
      assert.equal(await scalar("select cashier_id from public.device_shifts where id=$1",[shift]),null);
      await cash(past,"morning",cashier,device,clear);
      await assert.rejects(cash(past,"morning",cashier,device,clear),/already has a report/);
      assert.equal(await scalar("select count(*)::int from public.staff_daily_money_reports where shift_id=$1",[shift]),1);
    });
  } finally { await db.close(); }
});
