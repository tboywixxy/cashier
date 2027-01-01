import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import crypto from "node:crypto";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

function load(file, dependencies) {
  const source = readFileSync(new URL(`../${file}`,import.meta.url),"utf8");
  const { outputText } = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true,jsx:ts.JsxEmit.ReactJSX}});
  const loaded = {exports:{}};
  runInThisContext(`(function(module,exports,require){${outputText}\n})`,{filename:file})(loaded,loaded.exports,name => {
    if (!(name in dependencies)) throw new Error(`Unmocked module ${name}`);
    return dependencies[name];
  });
  return loaded.exports;
}
const validation = load("src/lib/validation.ts",{});
const routing = load("src/lib/voda-routing.ts",{"@/lib/validation":validation});
const dates = load("src/lib/report-date.ts",{"@/lib/validation":validation});
const remittances = load("src/lib/boss-remittances.ts",{"@/lib/validation":validation});
const id = n => `49000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const today = "2027-01-01", selected = "2026-12-29";
const cases = [
  ["cashier","submitCashierQuickReport","submit_quick_cashier_report"],
  ["confirmer","submitConfirmerQuickReport","submit_quick_confirmer_report"],
  ["confirmer","submitConfirmerTelecelReport","submit_quick_remittance"],
  ["customer-care","submitCustomerCareMtnReport","submit_quick_remittance"],
];
function fixture(role, actionName, rpcError=null) {
  const calls = [];
  const data = {
    companies:{id:id(1),timezone:"Africa/Lagos",name:"Company"},
    devices:[{id:id(2),name:"Device",active:true}],
    balance_types:[{id:id(3),name:"MTN"}],
    profiles:[{id:id(4),full_name:"Staff",active:true}],
  };
  const admin = {
    from(table) {
      let single = false;
      const q = {select(){return q;},eq(){return q;},order(){return q;},maybeSingle(){single=true;return q;},
        then(resolve,reject){return Promise.resolve({data:single && Array.isArray(data[table]) ? data[table][0] : data[table],error:null}).then(resolve,reject);}};
      return q;
    },
    async rpc(name,args){calls.push({name,args});return {data:1,error:rpcError};},
  };
  const action = load(`src/app/${role}/actions.ts`,{
    "node:crypto":crypto,
    "next/cache":{revalidatePath(){}},
    "next/navigation":{redirect(url){throw Object.assign(new Error("Redirect"),{url});}},
    "@/lib/supabase/admin":{createAdminClient(){return admin;}},
    "@/lib/validation":validation,
    "@/lib/voda-routing":routing,
    "@/lib/report-date":dates,
    "@/lib/format":{businessToday(){return today;}},
    "@/lib/boss-remittances":remittances,
  })[actionName];
  const form = new FormData();
  for (const [key,value] of Object.entries({company_id:id(1),device_id:id(2),cashier_name:" staff ",confirmer_name:"Staff",staff_name:"Staff",period:"morning",report_slot:"12pm",amount:"0",passcode:"1",business_date:selected})) form.set(key,value);
  for(const field of ["opening","received","spent","remaining"]) form.set(`${field}:${id(3)}`,"0");
  return {action,form,calls};
}
async function redirected(action,form) {
  try { await action(form); assert.fail("Expected redirect"); }
  catch(error) { if(!error.url) throw error; return new URL(error.url,"https://example.test"); }
}

test("report dates reject impossible days, future days and missing dates",() => {
  assert.equal(dates.reportDate("2024-02-29",today),"2024-02-29");
  for(const date of ["2026-02-29","2026-04-31","2027-01-02","2027-1-1","0000-01-01",null,""]) assert.throws(() => dates.reportDate(date,today),/valid report date/);
});

test("all quick actions pass the selected date and retain it after success or database errors",async () => {
  for (const [role,actionName,rpcName] of cases) {
    const f = fixture(role,actionName);
    f.form.set("reset_id",id(5));
    const success = await redirected(f.action,f.form);
    assert.equal(success.searchParams.get("date"),selected);
    assert.equal(success.searchParams.get("reset"),id(5));
    assert.equal(success.searchParams.has("error"),false,success.href);
    assert.equal(f.calls.length,1);
    assert.equal(f.calls[0].name,rpcName);
    assert.equal(f.calls[0].args.p_date,selected);
    assert.equal(f.calls[0].args.p_clear,id(5));
    const failed = fixture(role,actionName,{code:"P0001",message:"You already submitted for the selected date and shift. Ask your admin to clear it first."});
    const retry = await redirected(failed.action,failed.form);
    assert.equal(retry.searchParams.get("date"),selected);
    assert.match(retry.searchParams.get("error"),/already submitted/);
    if(actionName==="submitConfirmerTelecelReport") assert.equal(retry.searchParams.get("tab"),"telecel");
  }
});

test("backdated forms require today's passcode and invalid dates never reach the submission RPC",async () => {
  for(const [role,actionName] of cases) {
    const f = fixture(role,actionName);
    f.form.set("passcode","29");
    const wrongCode = await redirected(f.action,f.form);
    assert.equal(wrongCode.searchParams.get("error"),"Invalid passcode.");
    f.form.set("passcode","1");
    for(const invalid of ["2027-01-02","2026-02-30",""]) {
      f.form.set("business_date",invalid);
      const retry = await redirected(f.action,f.form);
      assert.match(retry.searchParams.get("error"),/valid report date/);
    }
    assert.equal(f.calls.length,0);
  }
});

function renderForm(role,file,component,draft,props) {
  const empty = () => null;
  const dependencies = {
    "react/jsx-runtime":jsx,
    react:{useEffect(){},useMemo(fn){return fn();},useState(){return [false,() => {}];},useSyncExternalStore(){return JSON.stringify(draft);}},
    "@/lib/report-date":dates,
    "@/lib/boss-remittances":remittances,
    "@/lib/format":load("src/lib/format.ts",{}),
    "@/lib/amount-format":load("src/lib/amount-format.ts",{}),
    "@/lib/admin-reconciliation":{decimal:String},
    "@/lib/money.mjs":{cents:BigInt},
    "@/components/custom-select":{CustomSelect:empty},
    "@/components/amount-input":{AmountInput:empty},
    "@/components/password-input":{PasswordInput:empty},
    "@/components/report-name-field":{ReportNameField:empty},
    "@/components/submit-button":{SubmitButton:({disabled,children}) => jsx.jsx("button",{disabled,children})},
    "./actions":Object.fromEntries(cases.map(([,name]) => [name,"/submit"])),
    "./cashier.module.css":{},
    "../cashier/cashier.module.css":{},
  };
  const Form = load(`src/app/${role}/${file}.tsx`,dependencies)[component];
  return renderToStaticMarkup(Form({companyId:id(1),reportDate:selected,devices:[{id:id(2),name:"Device"}],types:[],names:["Staff"],submitted:false,...props}));
}

test("selected device and time show a blocking message; confirmer and care checks use the entered name",() => {
  const cash = renderForm("cashier","cashier-quick-form","CashierQuickForm",{cashierName:"New name",deviceId:id(2),period:"morning",amounts:{}},{submittedBySlot:{[`${id(2)}:morning`]:"Staff"}});
  assert.match(cash,/Already submitted for 2026-12-29/);
  assert.match(cash,/<button disabled="">Already submitted/);
  assert.match(cash,/name="business_date" value="2026-12-29"/);
  const confirmerProps = {submittedByPeriod:{"staff:morning":"Staff"}};
  const confirm = draft => renderForm("confirmer","confirmer-quick-form","ConfirmerQuickForm",draft,confirmerProps);
  assert.match(confirm({confirmerName:" STAFF ",period:"morning",amounts:{}}),/<button disabled="">Already submitted/);
  assert.doesNotMatch(confirm({confirmerName:"Other person",period:"morning",amounts:{}}),/<button disabled/);
  const careProps = {submittedBySlot:{"12pm":[{staffName:"Staff",seat:1,amount:"0"}]}};
  const careForm = (name,props=careProps) => renderForm("customer-care","customer-care-form","CustomerCareMtnForm",{staffName:name,reportSlot:"12pm",amount:"0"},props);
  assert.match(careForm(" STAFF "),/<button disabled="">Already submitted/);
  assert.doesNotMatch(careForm("Other person"),/<button disabled/);
  careProps.submittedBySlot["12pm"].push({staffName:"Other person",seat:2,amount:"0"});
  assert.match(careForm("Third person"),/Both staff slots are already submitted/);
  assert.match(careForm("Third person"),/<button disabled="">Already submitted/);
  const telecel = renderForm("confirmer","confirmer-telecel-form","ConfirmerTelecelForm",{confirmerName:"Staff",reportSlot:"12pm",amount:"0"},{submittedBySlot:{"12pm":{staffName:"Staff",amount:"0"}}});
  assert.match(telecel,/<button disabled="">Already submitted/);
});
