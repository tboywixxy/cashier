import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import ts from "typescript";

function load(file, dependencies) {
  const source = readFileSync(new URL(`../${file}`,import.meta.url),"utf8");
  const { outputText } = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const loadedModule = {exports:{}};
  runInThisContext(`(function(module,exports,require,console){${outputText}\n})`,{filename:file})(loadedModule,loadedModule.exports,name => {
    if (!(name in dependencies)) throw new Error(`Unmocked module ${name}`);
    return dependencies[name];
  },{error(){}});
  return loadedModule.exports;
}

const validation = load("src/lib/validation.ts",{});
const target = {stage:"cashier",day:"2026-12-31",period:"morning",personId:"48000000-0000-4000-8000-000000000001",shiftId:"48000000-0000-4000-8000-000000000002",label:"Cashier 3"};
const clearId = "48000000-0000-4000-8000-000000000003";
function fixture({denied=false,refreshFails=false,rpcError=null}={}) {
  const calls = [], refreshed = [];
  const actions = load("src/app/dashboard/report-clear-actions.ts",{
    "next/cache":{revalidatePath(path,type){refreshed.push([path,type]);if(refreshFails)throw new Error("Cache unavailable");}},
    "@/lib/validation":validation,
    "@/lib/auth":{async requireActor(roles){assert.deepEqual(roles,["company_admin"]);if(denied)throw new Error("Denied");return {supabase:{async rpc(name,args){calls.push({name,args});return {data:name==="preview_report_clear"?{version:"a".repeat(32),counts:{allocations:1}}:clearId,error:rpcError};}}};}},
  });
  return {actions,calls,refreshed};
}

test("clear actions use the caller's admin session, scope and reviewed version",async () => {
  const f = fixture();
  assert.equal((await f.actions.previewReportClear(target)).preview.counts.allocations,1);
  assert.deepEqual(f.calls[0],{name:"preview_report_clear",args:{p_date:target.day,p_period:"morning",p_stage:"cashier",p_person:target.personId,p_shift:target.shiftId,p_seat:null}});
  assert.equal(f.refreshed.length,0);
  assert.deepEqual(await f.actions.clearReportRecords(target,"a".repeat(32)),{resubmitUrl:`/cashier?reset=${clearId}`});
  assert.equal(f.calls[1].args.p_version,"a".repeat(32));
  assert.deepEqual(f.refreshed[0],["/dashboard","layout"]);
  for (const stage of ["confirmer","telecel","customer-care"]) {
    const selected = {...target,stage,shiftId:undefined,seat:stage==="confirmer"?undefined:stage==="telecel"?1:2};
    const result = await f.actions.clearReportRecords(selected,"a".repeat(32));
    assert.match(result.resubmitUrl,stage==="customer-care"?/^\/customer-care\?reset=/:stage==="telecel"?/^\/confirmer\?tab=telecel&reset=/:/^\/confirmer\?reset=/);
  }
});

test("unauthorized or malformed clear requests do not reach the database",async () => {
  const denied = fixture({denied:true});
  await assert.rejects(denied.actions.previewReportClear(target),/Denied/);
  await assert.rejects(denied.actions.clearReportRecords(target,"a".repeat(32)),/Denied/);
  assert.equal(denied.calls.length,0);
  const f = fixture();
  for (const selected of [{...target,stage:"all"},{...target,shiftId:"bad"},{...target,personId:"bad"},{...target,period:"all"}]) {
    assert.ok((await f.actions.clearReportRecords(selected,"a".repeat(32))).error);
  }
  assert.ok((await f.actions.clearReportRecords(target,"bad-version")).error);
  assert.equal(f.calls.length,0);
});

test("a failed refresh still reports a committed reset and gives the resubmission link",async () => {
  const f = fixture({refreshFails:true});
  assert.deepEqual(await f.actions.clearReportRecords(target,"a".repeat(32)),{resubmitUrl:`/cashier?reset=${clearId}`});
  assert.equal(f.calls.length,1);
  const stale = fixture({rpcError:{message:"Records changed. Review the clear confirmation again."}});
  assert.match((await stale.actions.clearReportRecords(target,"a".repeat(32))).error,/Records changed/);
  assert.equal(stale.refreshed.length,0);
});

test("resubmission pages take the company from the scoped reset and expose no archived amounts",async () => {
  const filters = [];
  const record = {id:clearId,company_id:"company-b",business_date:"2026-12-30",period:"morning",snapshot:{device_shifts:[{device_id:"device-b"}],staff_daily_money_reports:[{received:"private amount"}],boss_remittance_reports:[]}};
  const query = {select(){return query;},eq(...args){filters.push(args);return query;},async maybeSingle(){return {data:record,error:null};}};
  const helper = load("src/lib/report-reset.ts",{
    "next/navigation":{notFound(){throw new Error("Not found");}},
    "@/lib/supabase/admin":{createAdminClient(){return {from(name){assert.equal(name,"admin_report_clears");return query;}};}},
  });
  const context = await helper.readReportReset(clearId,"cashier");
  assert.deepEqual(context,{id:clearId,companyId:"company-b",day:"2026-12-30",period:"morning",deviceId:"device-b",slots:[]});
  assert.deepEqual(filters,[["id",clearId],["stage","cashier"]]);
  await assert.rejects(helper.readReportReset("bad","cashier"),/Not found/);
  assert.equal(await helper.readReportReset(undefined,"cashier"),undefined);
});
