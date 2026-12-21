import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [admin, confirmer, cashier, other, company, otherCompany, type, otherType, fundingKey, allocationKey, legacyFunding] = Array.from({length:11},(_,i)=>id(i+1));
test('new transfers count immediately and save sender-entered before and after balances', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; create role authenticated; create role anon; create role service_role bypassrls; grant usage on schema auth to authenticated,service_role; create schema storage; create table storage.buckets(id text primary key,name text not null,public boolean,file_size_limit integer,allowed_mime_types text[]);`);
    const dir=new URL('../supabase/migrations/',import.meta.url);const files=(await readdir(dir)).filter(f=>f.endsWith('.sql')).sort();
    await db.exec((await readFile(new URL(files[0],dir),'utf8')).replace('create extension if not exists pgcrypto;',''));
    for(const file of files.slice(1))await db.exec(await readFile(new URL(file,dir),'utf8'));
    await db.exec(`insert into auth.users(id) values ('${admin}'),('${confirmer}'),('${cashier}'),('${other}');
      insert into public.companies(id,name,contact_email,subscription_status) values ('${company}','Test','x@example.test','active'),('${otherCompany}','Other','y@example.test','active');
      insert into public.profiles(id,company_id,full_name,email,role) values ('${admin}','${company}','Admin','a@example.test','company_admin'),('${confirmer}','${company}','Confirmer','b@example.test','confirmer'),('${cashier}','${company}','Cashier','c@example.test','cashier'),('${other}','${otherCompany}','Other','d@example.test','confirmer');
      insert into public.balance_types(id,company_id,name) values ('${type}','${company}','Naira'),('${otherType}','${otherCompany}','Naira');
      insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('${legacyFunding}','${company}','${confirmer}','${type}','2026-12-20',5,'${admin}');`);
    const as=async(user,sql,args=[])=>{await db.exec(`set role authenticated; set request.jwt.claim.sub='${user}'`);try{return await db.query(sql,args)}finally{await db.exec('reset role; reset request.jwt.claim.sub')}};
    await db.query('insert into public.confirmer_initial_balances(company_id,confirmer_id,balance_type_id,amount,created_by) values ($1,$2,$3,10,$4)',[company,confirmer,type,admin]);
    await assert.rejects(as(admin,'select public.admin_set_confirmer_initial_balance($1,$2,$3)',[confirmer,type,'10']));
    const fund=(user=admin,key=fundingKey,before='10.00',after='30.00')=>as(user,'select public.record_simple_funding($1,$2,$3,$4,$5,$6,$7) as id',[key,confirmer,'2026-12-20',type,'20',before,after]);
    await assert.rejects(fund(confirmer));
    await assert.rejects(fund(admin,id(99),'-1','0'));
    const first=(await fund()).rows[0].id;
    assert.equal((await fund()).rows[0].id,first);
    await assert.rejects(fund(admin,fundingKey,'10.00','31.00'),/already used/);
    const row=(await as(admin,'select amount,recipient_before,recipient_after from public.fundings_app where id=$1',[first])).rows[0];
    assert.deepEqual(row,{amount:'20.00',recipient_before:'10.00',recipient_after:'30.00'});
    const response=(await as(confirmer,'select status,actor_id from public.transfer_responses where funding_id=$1',[first])).rows[0];
    assert.deepEqual(response,{status:'recorded',actor_id:admin});
    await assert.rejects(as(admin, `insert into public.corrections(company_id,target_kind,target_id,original_amount,corrected_amount,reason,author_id) values ($1,'funding',$2,20,1,'test correction',$3)`,[company,first,admin]), /cannot be changed/);
    const available=()=>as(confirmer,'select available from public.confirmer_available() where balance_type_id=$1',[type]);
    assert.equal((await available()).rows[0].available,'30.00'); // legacy pending 5 is not reclassified
    await as(confirmer,'select public.record_staff_daily_money($1,$2,$3,$4,$5)',['2026-12-20',null,type,'19','29']);
    const confirmerReport=(await as(admin,'select actor_id,received,remaining from public.staff_daily_money_summary($1,$2) where actor_id=$3',['2026-12-20',null,confirmer])).rows[0];
    assert.deepEqual(confirmerReport,{actor_id:confirmer,received:'19.00',remaining:'29.00'});
    assert.equal((await available()).rows[0].available,'30.00');
    assert.equal((await as(cashier,'select * from public.staff_daily_money_summary($1,$2)',['2026-12-20',null])).rows.length,0);
    await assert.rejects(as(admin,'select public.record_staff_daily_money($1,$2,$3,$4,$5)',['2026-12-20',null,type,'19','29']));
    await assert.rejects(as(confirmer,'select public.transfer_answer($1,$2,$3,$4,$5)',['funding',first,'20','confirmed','']));
    await assert.rejects(as(admin,`insert into public.fundings(company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('${company}','${confirmer}','${type}','2026-12-20',1,'${admin}')`));
    const device=(await as(admin,"select public.add_device('Device') as id")).rows[0].id;
    const assignment=(await as(admin,'select public.set_device_shift_assignment($1,$2,$3) as id',[device,cashier,'morning'])).rows[0].id;
    const allocate=(key=allocationKey,after='25')=>as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7) as id',[key,assignment,'2026-12-20',type,'5','20',after]);
    const aid=(await allocate()).rows[0].id;assert.equal((await allocate()).rows[0].id,aid);
    await assert.rejects(allocate(allocationKey,'26'),/already used/);
    assert.equal((await available()).rows[0].available,'25.00');
    const ar=(await as(cashier,'select amount,recipient_before,recipient_after from public.allocations_app where id=$1',[aid])).rows[0];
    assert.deepEqual(ar,{amount:'5.00',recipient_before:'20.00',recipient_after:'25.00'});
    assert.equal((await as(cashier,'select status from public.transfer_responses where allocation_id=$1',[aid])).rows[0].status,'recorded');
    const shiftId = (await as(cashier,'select public.start_cashier_shift_without_opening($1,$2) as id',[assignment,'2026-12-20'])).rows[0].id;
    assert.equal((await as(cashier,'select public.start_cashier_shift_without_opening($1,$2) as id',[assignment,'2026-12-20'])).rows[0].id,shiftId);
    await assert.rejects(as(cashier,'select public.start_simple_cashier_shift($1,$2,$3::jsonb)',[assignment,'2026-12-20','[]']));
    const summary = (await as(cashier,'select opening,received,last_wallet from public.simple_cashier_wallet_summary($1,$2)',['2026-12-20',shiftId])).rows[0];
    assert.deepEqual(summary,{opening:null,received:'5.00',last_wallet:null}); // sender's reading is not a cashier report
    await assert.rejects(as(other,'select * from public.simple_cashier_wallet_summary($1,$2)',['2026-12-20',shiftId]));
    assert.equal((await as(admin,'select received from public.simple_cashier_wallet_summary($1,$2)',['2026-12-20',shiftId])).rows[0].received,'5.00');
    await assert.rejects(as(admin,'select public.record_cashier_wallet($1,$2,$3)',[shiftId,type,'5']));
    await assert.rejects(as(cashier,'select public.record_cashier_wallet($1,$2,$3)',[shiftId,type,'-1']));
    await assert.rejects(as(cashier,'select public.finish_simple_cashier_shift($1)',[shiftId]));
    await as(cashier,'select public.record_cashier_wallet($1,$2,$3)',[shiftId,type,'8.25']);
    await assert.rejects(as(cashier,'select public.finish_simple_cashier_shift($1)',[shiftId]), /received and money left/);
    await as(cashier,'select public.record_staff_daily_money($1,$2,$3,$4,$5)',['2026-12-20',shiftId,type,'4.25','8.25']);
    const report=(await as(admin,'select actor_id,received,remaining from public.staff_daily_money_summary($1,$2)',['2026-12-20',shiftId])).rows[0];
    assert.deepEqual(report,{actor_id:cashier,received:'4.25',remaining:'8.25'});
    assert.equal((await available()).rows[0].available,'25.00'); // staff reports do not create or credit transfers
    assert.equal((await as(admin,'select amount from public.cashier_wallet_entries_app where shift_id=$1',[shiftId])).rows[0].amount,'8.25');
    assert.equal((await as(cashier,'select last_wallet from public.simple_cashier_wallet_summary($1,$2)',['2026-12-20',shiftId])).rows[0].last_wallet,'8.25');
    assert.equal((await as(other,'select amount from public.cashier_wallet_entries_app where shift_id=$1',[shiftId])).rows.length,0);
    await as(cashier,'select public.record_cashier_wallet($1,$2,$3)',[shiftId,type,'9.99']);
    await as(cashier,'select public.finish_simple_cashier_shift($1)',[shiftId]);
    await as(cashier,'select public.finish_simple_cashier_shift($1)',[shiftId]);
    assert.deepEqual((await as(admin,'select status from public.device_shifts where id=$1',[shiftId])).rows[0],{status:'finished'});
    assert.equal((await as(admin,'select actual_closing from public.device_shift_balances_app where shift_id=$1',[shiftId])).rows[0].actual_closing,'8.25');
    await assert.rejects(as(cashier,'select public.record_cashier_wallet($1,$2,$3)',[shiftId,type,'9']));
    await assert.rejects(as(confirmer,'select public.record_assigned_allocation_v2($1,$2,$3,$4,$5,$6,$7,$8)',[id(88),assignment,'2026-12-20',null,type,'1','','']));
    const noReadings=(await as(admin,'select public.record_simple_funding($1,$2,$3,$4,$5,$6,$7) as id',[id(89),confirmer,'2026-12-20',type,'1',null,null])).rows[0].id;
    assert.deepEqual((await as(admin,'select recipient_before,recipient_after from public.fundings_app where id=$1',[noReadings])).rows[0],{recipient_before:null,recipient_after:null});
    const noReadingsAllocation=(await as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7) as id',[id(90),assignment,'2026-12-21',type,'1',null,null])).rows[0].id;
    assert.deepEqual((await as(cashier,'select recipient_before,recipient_after from public.allocations_app where id=$1',[noReadingsAllocation])).rows[0],{recipient_before:null,recipient_after:null});
    assert.deepEqual((await as(admin,'select confirmer_id,cashier_id,amount from public.cashier_transfer_totals($1)',['2026-12-20'])).rows,[{confirmer_id:confirmer,cashier_id:cashier,amount:'5.00'}]);
    await assert.rejects(as(cashier,'select public.cashier_transfer_totals($1)',['2026-12-20']));
    const newConfirmer=id(91);
    await db.exec(`insert into auth.users(id) values ('${newConfirmer}'); insert into public.profiles(id,company_id,full_name,email,role) values ('${newConfirmer}','${company}','New confirmer','new@example.test','confirmer');`);
    const noInitial=(await as(newConfirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7) as id',[id(92),assignment,'2026-12-21',type,'100',null,null])).rows[0].id;
    assert.ok(noInitial);
    assert.equal((await db.query('select count(*)::int as count from public.confirmer_initial_balances where confirmer_id=$1',[newConfirmer])).rows[0].count,0);
    const newConfirmerAvailable = (await as(newConfirmer,'select initial,received,allocated,available from public.confirmer_available() where balance_type_id=$1',[type])).rows[0];
    assert.deepEqual(newConfirmerAvailable,{initial:'0',received:'0',allocated:'100.00',available:'-100.00'});
    const newAdminLedger = (await as(admin,'select opening,received,allocated,available from public.admin_confirmer_balances($1) where confirmer_id=$2 and balance_type_id=$3',['2026-12-21',newConfirmer,type])).rows[0];
    assert.deepEqual(newAdminLedger,{opening:'0',received:'0',allocated:'100.00',available:'-100.00'});
    const newReconciliationLedger = (await as(admin,'select opening,received,allocated,available from public.reconciliation_confirmer_balances($1) where confirmer_id=$2 and balance_type_id=$3',['2026-12-21',newConfirmer,type])).rows[0];
    assert.deepEqual(newReconciliationLedger,{opening:'0',received:'0',allocated:'100.00',available:'-100.00'});
    // Confirmer can still report sent amount even after cashier finishes their shift.
    const postFinishReport = (await as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7) as id',[id(93),assignment,'2026-12-20',type,'12',null,null])).rows[0].id;
    assert.ok(postFinishReport);
    // Morning and night shifts stay separate for boss notes, confirmer received reports, and cashier sent reports.
    const nightAssignment = (await as(admin,'select public.set_device_shift_assignment($1,$2,$3) as id',[device,cashier,'night'])).rows[0].id;
    await as(admin,'select public.record_simple_funding($1,$2,$3,$4,$5,$6,$7,$8)',[id(94),confirmer,'2026-12-22',type,'100',null,null,'morning']);
    await as(admin,'select public.record_simple_funding($1,$2,$3,$4,$5,$6,$7,$8)',[id(95),confirmer,'2026-12-22',type,'250',null,null,'night']);
    await as(confirmer,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6)',['2026-12-22',null,type,'90','0','morning']);
    await as(confirmer,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6)',['2026-12-22',null,type,'240','0','night']);
    await as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7)',[id(96),assignment,'2026-12-22',type,'40',null,null]);
    await as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7)',[id(97),nightAssignment,'2026-12-22',type,'75',null,null]);
    const shiftTotals = (await as(confirmer,'select period,amount from public.cashier_transfer_totals($1) order by period',['2026-12-22'])).rows;
    assert.deepEqual(shiftTotals,[{period:'morning',amount:'40.00'},{period:'night',amount:'75.00'}]);
    const confirmerShiftReports = (await as(confirmer,'select period,received from public.staff_daily_money_summary($1,$2) order by period',['2026-12-22',null])).rows;
    assert.deepEqual(confirmerShiftReports,[{period:'morning',received:'90.00'},{period:'night',received:'240.00'}]);
    const adminShiftSummary = (await as(admin,'select period,boss_sent,sent_to_cashiers from public.admin_confirmer_shift_summary($1) where confirmer_id=$2 and balance_type_id=$3 order by period',['2026-12-22',confirmer,type])).rows;
    assert.deepEqual(adminShiftSummary,[{period:'morning',boss_sent:'100.00',sent_to_cashiers:'40.00'},{period:'night',boss_sent:'250.00',sent_to_cashiers:'75.00'}]);
    const auditPeriods = (await as(admin,`select action, details->>'period' as period from public.audit_events where details->>'business_date'='2026-12-22' and action in ('funding.created','allocation.created','staff.money_reported') order by action, period`)).rows;
    assert.deepEqual(auditPeriods,[
      {action:'allocation.created',period:'morning'},
      {action:'allocation.created',period:'night'},
      {action:'funding.created',period:'morning'},
      {action:'funding.created',period:'night'},
      {action:'staff.money_reported',period:'morning'},
      {action:'staff.money_reported',period:'night'},
    ]);
    const batchRows = [
      {confirmer_id:confirmer,balance_type_id:type,amount:'1.00'},
      {confirmer_id:newConfirmer,balance_type_id:type,amount:'2.00'},
    ];
    const batch = (key,rows) => as(admin,'select public.record_simple_funding_batch($1,$2,$3,$4::jsonb) as count',[key,'2026-12-23','morning',JSON.stringify(rows)]);
    assert.equal((await batch(id(98),batchRows)).rows[0].count,2);
    assert.equal((await batch(id(98),batchRows)).rows[0].count,2);
    await assert.rejects(batch(id(98),[{...batchRows[0],amount:'3.00'},batchRows[1]]),/already used/);
    await assert.rejects(batch(id(99),[batchRows[0],{...batchRows[1],balance_type_id:otherType}]),/Choose an active balance type/);
    const batchCount = (await as(admin,'select count(*)::int as count from public.fundings where business_date=$1',['2026-12-23'])).rows[0].count;
    assert.equal(batchCount,2);
    const customType = id(100);
    await as(admin,'insert into public.balance_types(id,company_id,name) values ($1,$2,$3)',[customType,company,'Custom wallet']);
    await as(admin,'select public.record_simple_funding($1,$2,$3,$4,$5,$6,$7,$8)',[id(101),confirmer,'2026-12-24',customType,'10',null,null,'morning']);
    await as(confirmer,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6)',['2026-12-24',null,customType,'10','7','morning']);
    await as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7)',[id(102),assignment,'2026-12-24',customType,'3',null,null]);
    const customShift = (await as(cashier,'select public.start_cashier_shift_without_opening($1,$2) as id',[assignment,'2026-12-24'])).rows[0].id;
    assert.equal((await as(cashier,'select count(*)::int as count from public.device_shift_balances where shift_id=$1 and balance_type_id=$2',[customShift,customType])).rows[0].count,1);
    await as(cashier,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6)',['2026-12-24',customShift,customType,'3','1','morning']);
    const laterType = id(103);
    await as(admin,'insert into public.balance_types(id,company_id,name) values ($1,$2,$3)',[laterType,company,'Later wallet']);
    assert.equal((await as(cashier,'select count(*)::int as count from public.device_shift_balances where shift_id=$1 and balance_type_id=$2',[customShift,laterType])).rows[0].count,1);
    for (const balanceType of [type,laterType]) await as(cashier,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6)',['2026-12-24',customShift,balanceType,'0','0','morning']);
    await as(cashier,'select public.finish_simple_cashier_shift($1)',[customShift]);
    assert.equal((await as(cashier,'select actual_closing from public.device_shift_balances where shift_id=$1 and balance_type_id=$2',[customShift,customType])).rows[0].actual_closing,'1.00');
  } finally { await db.close(); }
});
