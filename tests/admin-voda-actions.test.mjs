import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

function load(file, dependencies={}) {
  const source=readFileSync(new URL(`../${file}`,import.meta.url),"utf8");
  const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}});
  const loaded={exports:{}};
  runInThisContext(`(function(module,exports,require,console){${outputText}\n})`,{filename:file})(loaded,loaded.exports,name => {
    if(!(name in dependencies)) throw new Error(`Unmocked ${name}`);
    return dependencies[name];
  },{error(){}});
  return loaded.exports;
}
const validation=load("src/lib/validation.ts");
const routing=load("src/lib/voda-routing.ts",{"@/lib/validation":validation});
const id=n=>`50000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
function fixture({denied=false,rpcError=null,refreshFails=false}={}) {
  const calls=[],refreshes=[];
  const actions=load("src/app/dashboard/admin-voda-actions.ts",{
    "@/lib/validation":validation,
    "@/lib/voda-routing":routing,
    "@/lib/auth":{async requireActor(roles){
      assert.deepEqual(roles,["company_admin"]);
      if(denied)throw new validation.InputError("Administrator access required.");
      return {supabase:{async rpc(name,args){calls.push({name,args});return {data:id(5),error:rpcError};}}};
    }},
    "next/cache":{revalidatePath(...args){refreshes.push(args);if(refreshFails)throw Error("Cache failed");}},
  });
  const form=new FormData();
  for(const [key,value] of Object.entries({device_id:id(1),business_date:"2027-01-01",period:"morning",balance_type_id:id(2),amount:"50",expected_amount:"20"}))form.set(key,value);
  return {actions,form,calls,refreshes};
}
test("Voda save uses the authenticated admin, exact scope and reviewed total",async () => {
  const f=fixture();
  assert.deepEqual(await f.actions.saveAdminVodaSent({},f.form),{success:"Voda amount saved."});
  assert.deepEqual(f.calls,[{name:"admin_set_voda_sent",args:{p_device:id(1),p_period:"morning",p_date:"2027-01-01",p_type:id(2),p_amount:"50",p_expected:"20"}}]);
  assert.deepEqual(f.refreshes,[["/dashboard","layout"]]);
});
test("Voda save denies non-admins and invalid fields before the RPC",async () => {
  const denied=fixture({denied:true});
  assert.ok((await denied.actions.saveAdminVodaSent({},denied.form)).error);
  assert.equal(denied.calls.length,0);
  for(const [key,value] of [["period","all"],["device_id","invalid"],["balance_type_id","invalid"],["amount","-1"],["expected_amount",""]]) {
    const f=fixture();f.form.set(key,value);
    assert.ok((await f.actions.saveAdminVodaSent({},f.form)).error,key);
    assert.equal(f.calls.length,0);
  }
});
test("a stale total is reported, and a refresh failure does not undo a saved total",async () => {
  const stale=fixture({rpcError:{code:"P0001",message:"Voda records changed. Refresh and try again."}});
  assert.match((await stale.actions.saveAdminVodaSent({},stale.form)).error,/records changed/);
  assert.equal(stale.refreshes.length,0);
  const saved=fixture({refreshFails:true});
  assert.deepEqual(await saved.actions.saveAdminVodaSent({},saved.form),{success:"Voda amount saved."});
});
test("the small Voda form shows the selected device, date, shift and saved amount",() => {
  const {AdminVodaForm}=load("src/app/dashboard/admin-voda-form.tsx",{
    "react/jsx-runtime":jsx,
    react:{useActionState(){return [{},"/save-voda"];},useId(){return "voda-amount";}},
    "@/components/amount-input":{AmountInput:({defaultValue,...props})=>jsx.jsx("input",{...props,defaultValue})},
    "@/components/submit-button":{SubmitButton:({children,disabled})=>jsx.jsx("button",{disabled,children})},
    "@/lib/format":load("src/lib/format.ts"),
    "@/lib/amount-format":load("src/lib/amount-format.ts"),
    "./admin-voda-actions":{saveAdminVodaSent(){}},
    "./reconciliation.module.css":{},
  });
  const props={day:"2027-01-01",period:"night",deviceId:id(1),deviceName:"Cashier device 3",typeId:id(2),typeName:"Voda",total:"50.00",enabled:true};
  const html=renderToStaticMarkup(AdminVodaForm(props));
  assert.match(html,/<h2>Voda sent<\/h2>/);
  assert.match(html,/Cashier device 3/);
  assert.match(html,/Night/);
  assert.match(html,/name="business_date" value="2027-01-01"/);
  assert.match(html,/name="expected_amount" value="50.00"/);
  assert.match(html,/name="amount"[^>]*value="50.00"/);
  assert.doesNotMatch(html,/<button disabled/);
  assert.match(renderToStaticMarkup(AdminVodaForm({...props,enabled:false})),/<button disabled/);
});
