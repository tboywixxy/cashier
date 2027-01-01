import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

function load(file,dependencies={}) {
  const source=readFileSync(new URL(`../${file}`,import.meta.url),"utf8");
  const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}});
  const loaded={exports:{}};
  runInThisContext(`(function(module,exports,require){${outputText}\n})`,{filename:file})(loaded,loaded.exports,name => {
    if(!(name in dependencies))throw Error(`Unmocked ${name}`);
    return dependencies[name];
  });
  return loaded.exports;
}
const validation=load("src/lib/validation.ts");
const routing=load("src/lib/voda-routing.ts",{"@/lib/validation":validation});
const missing={code:"42703",message:"column balance_types.confirmer_enabled does not exist"};
const {VodaSetupNotice}=load("src/components/voda-setup-notice.tsx",{"react/jsx-runtime":jsx,"@/lib/voda-routing":routing});

test("missing Voda schema gives an actionable message and other errors stay intact",() => {
  assert.equal(routing.isMissingVodaRouting(missing),true);
  assert.equal(routing.isMissingVodaRouting({code:"PGRST204",message:"Could not find confirmer_enabled in the schema cache"}),true);
  assert.equal(routing.isMissingVodaRouting({code:"PGRST202",message:"Could not find public.admin_set_voda_sent"}),true);
  assert.equal(validation.errorMessage(routing.vodaRoutingError(missing)),routing.VODA_STAFF_SETUP_MESSAGE);
  assert.equal(validation.errorMessage(routing.vodaRoutingError(missing,true)),routing.VODA_ADMIN_SETUP_MESSAGE);
  for(const error of [null,{code:"42703",message:"column unrelated does not exist"},{code:"42501",message:"Permission denied"}]) {
    assert.equal(routing.isMissingVodaRouting(error),false);
    assert.equal(routing.vodaRoutingError(error),error);
  }
});

test("confirmer page renders a setup notice instead of throwing when migration 050 is missing",async () => {
  const query=table => {
    const q={select(){return q;},eq(){return q;},is(){return q;},order(){return q;},then(resolve,reject){
      const data=table==="companies"?[{id:"company",name:"Company",timezone:"UTC"}]:table==="profiles"?[{id:"staff",company_id:"company",full_name:"Staff",active:true}]:[];
      return Promise.resolve({data:table==="balance_types"?null:data,error:table==="balance_types"?missing:null}).then(resolve,reject);
    }};
    return q;
  };
  const empty=()=>null;
  let shiftRendered=false;
  const Page=load("src/app/confirmer/page.tsx",{
    "react/jsx-runtime":jsx,
    "@/components/report-date-picker":{ReportDatePicker:empty},
    "@/components/voda-setup-notice":{VodaSetupNotice},
    "@/components/report-reset-notice":{ReportResetNotice:empty},
    "@/lib/voda-routing":routing,
    "@/lib/report-date":load("src/lib/report-date.ts",{"@/lib/validation":validation}),
    "@/lib/report-reset":{async readReportReset(){return undefined;}},
    "@/lib/supabase/admin":{createAdminClient(){return {from:query};}},
    "@/lib/format":{businessToday(){return "2027-01-01";}},
    "next/link":({children,href})=>jsx.jsx("a",{href,children}),
    "next/image":empty,
    "lucide-react":{ArrowLeft:empty},
    "./confirmer-quick-form":{ConfirmerQuickForm(){shiftRendered=true;return null;}},
    "./confirmer-telecel-form":{ConfirmerTelecelForm:()=>jsx.jsx("p",{children:"Telecel form"})},
    "../cashier/cashier.module.css":{},
  }).default;
  const html=renderToStaticMarkup(await Page({searchParams:Promise.resolve({})}));
  assert.match(html,/role="alert"/);
  assert.match(html,/Voda reporting setup is incomplete/);
  assert.doesNotMatch(html,/Ask your admin to add active money types/);
  assert.equal(shiftRendered,false);
  const telecel=renderToStaticMarkup(await Page({searchParams:Promise.resolve({tab:"telecel"})}));
  assert.match(telecel,/Telecel form/);
});
