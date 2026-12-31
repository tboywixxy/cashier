import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const dayOffset = (days) => {
  const value = new Date(Date.now() + days * 86400000);
  return value.toISOString().slice(0, 10);
};
const [today, yesterday, tomorrow] = [dayOffset(0), dayOffset(-1), dayOffset(1)];
const [admin, confirmer, cashier, other, company, otherCompany, type, otherType, fundingKey, allocationKey, legacyFunding] = Array.from({length:11},(_,i)=>id(i+1));
test('new transfers count immediately and save sender-entered before and after balances', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; create role authenticated; create role anon; create role service_role bypassrls; grant usage on schema auth to authenticated,service_role; create schema storage; create table storage.buckets(id text primary key,name text not null,public boolean,file_size_limit integer,allowed_mime_types text[]);`);
    const dir=new URL('../supabase/migrations/',import.meta.url);const files=(await readdir(dir)).filter(f=>f.endsWith('.sql')).sort();
    await db.exec((await readFile(new URL(files[0],dir),'utf8')).replace('create extension if not exists pgcrypto;',''));
    for(const file of files.slice(1))await db.exec(await readFile(new URL(file,dir),'utf8'));
    await db.exec(`insert into auth.users(id) values ('${admin}'),('${confirmer}'),('${cashier}'),('${other}');
      insert into public.companies(id,name,contact_email,timezone,subscription_status) values ('${company}','Test','x@example.test','UTC','active'),('${otherCompany}','Other','y@example.test','UTC','active');
      insert into public.profiles(id,company_id,full_name,email,role) values ('${admin}','${company}','Admin','a@example.test','company_admin'),('${confirmer}','${company}','Confirmer','b@example.test','confirmer'),('${cashier}','${company}','Cashier','c@example.test','cashier'),('${other}','${otherCompany}','Other','d@example.test','confirmer');
      insert into public.balance_types(id,company_id,name) values ('${type}','${company}','Naira'),('${otherType}','${otherCompany}','Naira');
      insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('${legacyFunding}','${company}','${confirmer}','${type}','${today}',5,'${admin}');`);
    const as=async(user,sql,args=[])=>{await db.exec(`set role authenticated; set request.jwt.claim.sub='${user}'`);try{return await db.query(sql,args)}finally{await db.exec('reset role; reset request.jwt.claim.sub')}};
    await db.query('insert into public.confirmer_initial_balances(company_id,confirmer_id,balance_type_id,amount,created_by) values ($1,$2,$3,10,$4)',[company,confirmer,type,admin]);
    await assert.rejects(as(admin,'select public.admin_set_confirmer_initial_balance($1,$2,$3)',[confirmer,type,'10']));
    const fund=(user=admin,key=fundingKey,before='10.00',after='30.00')=>as(user,'select public.record_simple_funding($1,$2,$3,$4,$5,$6,$7) as id',[key,confirmer,today,type,'20',before,after]);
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
    await as(confirmer,'select public.record_staff_daily_money($1,$2,$3,$4,$5)',[today,null,type,'19','29']);
    const confirmerReport=(await as(admin,'select actor_id,received,remaining from public.staff_daily_money_summary($1,$2) where actor_id=$3',[today,null,confirmer])).rows[0];
    assert.deepEqual(confirmerReport,{actor_id:confirmer,received:'19.00',remaining:'29.00'});
    assert.equal((await available()).rows[0].available,'30.00');
    assert.equal((await as(cashier,'select * from public.staff_daily_money_summary($1,$2)',[today,null])).rows.length,0);
    await assert.rejects(as(admin,'select public.record_staff_daily_money($1,$2,$3,$4,$5)',[today,null,type,'19','29']));
    await assert.rejects(as(confirmer,'select public.transfer_answer($1,$2,$3,$4,$5)',['funding',first,'20','confirmed','']));
    await assert.rejects(as(admin,`insert into public.fundings(company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('${company}','${confirmer}','${type}','${today}',1,'${admin}')`));
    const device=(await as(admin,"select public.add_device('Device') as id")).rows[0].id;
    const assignment=(await as(admin,'select public.set_device_shift_assignment($1,$2,$3) as id',[device,cashier,'morning'])).rows[0].id;
    const allocate=(key=allocationKey,after='25')=>as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7) as id',[key,assignment,today,type,'5','20',after]);
    const aid=(await allocate()).rows[0].id;assert.equal((await allocate()).rows[0].id,aid);
    await assert.rejects(allocate(allocationKey,'26'),/already used/);
    assert.equal((await available()).rows[0].available,'25.00');
    const ar=(await as(cashier,'select amount,recipient_before,recipient_after from public.allocations_app where id=$1',[aid])).rows[0];
    assert.deepEqual(ar,{amount:'5.00',recipient_before:'20.00',recipient_after:'25.00'});
    assert.equal((await as(cashier,'select status from public.transfer_responses where allocation_id=$1',[aid])).rows[0].status,'recorded');
    const shiftId = (await as(cashier,'select public.start_cashier_shift_without_opening($1,$2) as id',[assignment,today])).rows[0].id;
    assert.equal((await as(cashier,'select public.start_cashier_shift_without_opening($1,$2) as id',[assignment,today])).rows[0].id,shiftId);
    await assert.rejects(as(cashier,'select public.start_simple_cashier_shift($1,$2,$3::jsonb)',[assignment,today,'[]']));
    const summary = (await as(cashier,'select opening,received,last_wallet from public.simple_cashier_wallet_summary($1,$2)',[today,shiftId])).rows[0];
    assert.deepEqual(summary,{opening:null,received:'5.00',last_wallet:null}); // sender's reading is not a cashier report
    await assert.rejects(as(other,'select * from public.simple_cashier_wallet_summary($1,$2)',[today,shiftId]));
    assert.equal((await as(admin,'select received from public.simple_cashier_wallet_summary($1,$2)',[today,shiftId])).rows[0].received,'5.00');
    await assert.rejects(as(admin,'select public.record_cashier_wallet($1,$2,$3)',[shiftId,type,'5']));
    await assert.rejects(as(cashier,'select public.record_cashier_wallet($1,$2,$3)',[shiftId,type,'-1']));
    await assert.rejects(as(cashier,'select public.finish_simple_cashier_shift($1)',[shiftId]));
    await as(cashier,'select public.record_cashier_wallet($1,$2,$3)',[shiftId,type,'8.25']);
    await assert.rejects(as(cashier,'select public.finish_simple_cashier_shift($1)',[shiftId]), /received and money left/);
    await as(cashier,'select public.record_staff_daily_money($1,$2,$3,$4,$5)',[today,shiftId,type,'4.25','8.25']);
    const report=(await as(admin,'select actor_id,received,remaining from public.staff_daily_money_summary($1,$2)',[today,shiftId])).rows[0];
    assert.deepEqual(report,{actor_id:cashier,received:'4.25',remaining:'8.25'});
    assert.equal((await available()).rows[0].available,'25.00'); // staff reports do not create or credit transfers
    assert.equal((await as(admin,'select amount from public.cashier_wallet_entries_app where shift_id=$1',[shiftId])).rows[0].amount,'8.25');
    assert.equal((await as(cashier,'select last_wallet from public.simple_cashier_wallet_summary($1,$2)',[today,shiftId])).rows[0].last_wallet,'8.25');
    assert.equal((await as(other,'select amount from public.cashier_wallet_entries_app where shift_id=$1',[shiftId])).rows.length,0);
    await as(cashier,'select public.record_cashier_wallet($1,$2,$3)',[shiftId,type,'9.99']);
    await as(cashier,'select public.finish_simple_cashier_shift($1)',[shiftId]);
    await as(cashier,'select public.finish_simple_cashier_shift($1)',[shiftId]);
    assert.deepEqual((await as(admin,'select status from public.device_shifts where id=$1',[shiftId])).rows[0],{status:'finished'});
    assert.equal((await as(admin,'select actual_closing from public.device_shift_balances_app where shift_id=$1',[shiftId])).rows[0].actual_closing,'8.25');
    await assert.rejects(as(cashier,'select public.record_cashier_wallet($1,$2,$3)',[shiftId,type,'9']));
    await assert.rejects(as(confirmer,'select public.record_assigned_allocation_v2($1,$2,$3,$4,$5,$6,$7,$8)',[id(88),assignment,today,null,type,'1','','']));
    const noReadings=(await as(admin,'select public.record_simple_funding($1,$2,$3,$4,$5,$6,$7) as id',[id(89),confirmer,today,type,'1',null,null])).rows[0].id;
    assert.deepEqual((await as(admin,'select recipient_before,recipient_after from public.fundings_app where id=$1',[noReadings])).rows[0],{recipient_before:null,recipient_after:null});
    const device2=(await as(admin,"select public.add_device('Device 2') as id")).rows[0].id;
    const assignment2=(await as(admin,'select public.set_device_shift_assignment($1,$2,$3) as id',[device2,cashier,'morning'])).rows[0].id;
    const noReadingsAllocation=(await as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7) as id',[id(90),assignment2,today,type,'1',null,null])).rows[0].id;
    assert.deepEqual((await as(cashier,'select recipient_before,recipient_after from public.allocations_app where id=$1',[noReadingsAllocation])).rows[0],{recipient_before:null,recipient_after:null});
    assert.deepEqual((await as(admin,'select confirmer_id,cashier_id,amount from public.cashier_transfer_totals($1) where device_id=$2',[today,device])).rows,[{confirmer_id:confirmer,cashier_id:cashier,amount:'5.00'}]);
    await assert.rejects(as(cashier,'select public.cashier_transfer_totals($1)',[today]));
    const newConfirmer=id(91);
    await db.exec(`insert into auth.users(id) values ('${newConfirmer}'); insert into public.profiles(id,company_id,full_name,email,role) values ('${newConfirmer}','${company}','New confirmer','new@example.test','confirmer');`);
    const noInitial=(await as(newConfirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7) as id',[id(92),assignment2,today,type,'100',null,null])).rows[0].id;
    assert.ok(noInitial);
    assert.equal((await db.query('select count(*)::int as count from public.confirmer_initial_balances where confirmer_id=$1',[newConfirmer])).rows[0].count,0);
    const newConfirmerAvailable = (await as(newConfirmer,'select initial,received,allocated,available from public.confirmer_available() where balance_type_id=$1',[type])).rows[0];
    assert.deepEqual(newConfirmerAvailable,{initial:'0',received:'0',allocated:'100.00',available:'-100.00'});
    const newAdminLedger = (await as(admin,'select opening,received,allocated,available from public.admin_confirmer_balances($1) where confirmer_id=$2 and balance_type_id=$3',[today,newConfirmer,type])).rows[0];
    assert.deepEqual(newAdminLedger,{opening:'0',received:'0',allocated:'100.00',available:'-100.00'});
    const newReconciliationLedger = (await as(admin,'select opening,received,allocated,available from public.reconciliation_confirmer_balances($1) where confirmer_id=$2 and balance_type_id=$3',[today,newConfirmer,type])).rows[0];
    assert.deepEqual(newReconciliationLedger,{opening:'0',received:'0',allocated:'100.00',available:'-100.00'});
    // Confirmer can still report sent amount even after cashier finishes their shift.
    const postFinishReport = (await as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7) as id',[id(93),assignment,today,type,'12',null,null])).rows[0].id;
    assert.ok(postFinishReport);
    // Morning and night shifts stay separate for boss notes, confirmer received reports, and cashier sent reports.
    const nightAssignment = (await as(admin,'select public.set_device_shift_assignment($1,$2,$3) as id',[device,cashier,'night'])).rows[0].id;
    await as(admin,'select public.record_simple_funding($1,$2,$3,$4,$5,$6,$7,$8)',[id(94),confirmer,today,type,'100',null,null,'morning']);
    await as(admin,'select public.record_simple_funding($1,$2,$3,$4,$5,$6,$7,$8)',[id(95),confirmer,today,type,'250',null,null,'night']);
    await as(confirmer,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6)',[today,null,type,'90','0','morning']);
    await as(confirmer,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6)',[today,null,type,'240','0','night']);
    await as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7)',[id(96),assignment,today,type,'40',null,null]);
    await as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7)',[id(97),nightAssignment,today,type,'75',null,null]);
    const shiftTotals = (await as(confirmer,'select period,amount from public.cashier_transfer_totals($1) where device_id=$2 order by period',[today,device])).rows;
    assert.deepEqual(shiftTotals,[{period:'morning',amount:'57.00'},{period:'night',amount:'75.00'}]);
    const confirmerShiftReports = (await as(confirmer,'select period,received from public.staff_daily_money_summary($1,$2) order by period',[today,null])).rows;
    assert.deepEqual(confirmerShiftReports,[{period:'morning',received:'90.00'},{period:'night',received:'240.00'}]);
    const adminShiftSummary = (await as(admin,'select period,boss_sent,sent_to_cashiers from public.admin_confirmer_shift_summary($1) where confirmer_id=$2 and balance_type_id=$3 order by period',[today,confirmer,type])).rows;
    assert.deepEqual(adminShiftSummary,[{period:'morning',boss_sent:'121.00',sent_to_cashiers:'58.00'},{period:'night',boss_sent:'250.00',sent_to_cashiers:'75.00'}]);
    const batchRows = [
      {confirmer_id:confirmer,balance_type_id:type,amount:'1.00'},
      {confirmer_id:newConfirmer,balance_type_id:type,amount:'2.00'},
    ];
    const batch = (key,rows) => as(admin,'select public.record_simple_funding_batch($1,$2,$3,$4::jsonb) as count',[key,yesterday,'morning',JSON.stringify(rows)]);
    assert.equal((await batch(id(98),batchRows)).rows[0].count,2);
    assert.equal((await batch(id(98),batchRows)).rows[0].count,2);
    await assert.rejects(batch(id(98),[{...batchRows[0],amount:'3.00'},batchRows[1]]),/already used/);
    await assert.rejects(batch(id(99),[batchRows[0],{...batchRows[1],balance_type_id:otherType}]),/Choose an active balance type/);
    const batchCount = (await as(admin,'select count(*)::int as count from public.fundings where business_date=$1',[yesterday])).rows[0].count;
    assert.equal(batchCount,2);
    const customType = id(100);
    await as(admin,'insert into public.balance_types(id,company_id,name) values ($1,$2,$3)',[customType,company,'Custom wallet']);
    const device3=(await as(admin,"select public.add_device('Device 3') as id")).rows[0].id;
    const assignment3=(await as(admin,'select public.set_device_shift_assignment($1,$2,$3) as id',[device3,cashier,'morning'])).rows[0].id;
    await as(admin,'select public.record_simple_funding($1,$2,$3,$4,$5,$6,$7,$8)',[id(101),confirmer,today,customType,'10',null,null,'morning']);
    await as(confirmer,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6,$7,$8)',[today,null,customType,'10','7','morning',null,'5']);
    await as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7)',[id(102),assignment3,today,customType,'3',null,null]);
    const customShift = (await as(cashier,'select public.start_cashier_shift_without_opening($1,$2) as id',[assignment3,today])).rows[0].id;
    assert.equal((await as(cashier,'select count(*)::int as count from public.device_shift_balances where shift_id=$1 and balance_type_id=$2',[customShift,customType])).rows[0].count,1);
    await as(cashier,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6,$7,$8)',[today,customShift,customType,'3','1','morning','2.5','4']);
    const customCashierReport = (await as(admin,'select opening,received,spent,remaining from public.staff_daily_money_summary($1,$2) where balance_type_id=$3',[today,customShift,customType])).rows[0];
    assert.deepEqual(customCashierReport,{opening:'4.00',received:'3.00',spent:'2.50',remaining:'1.00'});
    const customConfirmerReport = (await as(admin,'select opening,received,spent,remaining from public.staff_daily_money_summary($1,$2) where actor_id=$3 and balance_type_id=$4',[today,null,confirmer,customType])).rows[0];
    assert.deepEqual(customConfirmerReport,{opening:'5.00',received:'10.00',spent:null,remaining:'7.00'});
    await assert.rejects(as(cashier,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6,$7,$8)',[today,customShift,customType,'3','1','morning','-1','4']),/Enter valid amounts/);
    await assert.rejects(as(cashier,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6,$7,$8)',[today,customShift,customType,'3','1','morning','2.5','-1']),/Enter valid amounts/);
    await assert.rejects(as(confirmer,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6,$7,$8)',[today,null,customType,'10','7','morning','1','5']),/Invalid report/);
    const spentAudit = (await as(admin,`select details->>'opening' as opening, details->>'spent' as spent from public.audit_events where action='staff.money_reported' and details->>'business_date'=$1 and details->>'shift_id'=$2 and details->>'balance_type_id'=$3 order by created_at desc limit 1`,[today,customShift,customType])).rows[0];
    assert.deepEqual(spentAudit,{opening:'4',spent:'2.5'});
    const laterType = id(103);
    await as(admin,'insert into public.balance_types(id,company_id,name) values ($1,$2,$3)',[laterType,company,'Later wallet']);
    assert.equal((await as(cashier,'select count(*)::int as count from public.device_shift_balances where shift_id=$1 and balance_type_id=$2',[customShift,laterType])).rows[0].count,1);
    for (const balanceType of [type,laterType]) await as(cashier,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6)',[today,customShift,balanceType,'0','0','morning']);
    await as(cashier,'select public.finish_simple_cashier_shift($1)',[customShift]);
    assert.equal((await as(cashier,'select actual_closing from public.device_shift_balances where shift_id=$1 and balance_type_id=$2',[customShift,customType])).rows[0].actual_closing,'1.00');
    // Staff cannot edit yesterday or tomorrow; only admin can edit any date and any row details.
    for (const blockedDate of [yesterday, tomorrow]) {
      await assert.rejects(as(confirmer,'select public.record_staff_daily_money($1,$2,$3,$4,$5,$6)',[blockedDate,null,type,'10','5','morning']),/Only today's/);
      await assert.rejects(as(confirmer,'select public.record_simple_allocation($1,$2,$3,$4,$5,$6,$7)',[id(104),assignment,blockedDate,type,'10',null,null]),/Only today's/);
      await assert.rejects(as(cashier,'select public.start_cashier_shift_without_opening($1,$2)',[assignment,blockedDate]),/Only today's/);
    }
    await as(admin,'select public.admin_edit_staff_report($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[yesterday,'morning',confirmer,null,type,'50','12','62',null,'12']);
    const adminEditedYesterday = (await as(admin,'select opening,received,remaining from public.staff_daily_money_summary($1,$2) where actor_id=$3 and balance_type_id=$4',[yesterday,null,confirmer,type])).rows[0];
    assert.deepEqual(adminEditedYesterday,{opening:'50.00',received:'12.00',remaining:'62.00'});
    await as(admin,'select public.admin_edit_staff_report($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[today,'morning',cashier,customShift,customType,'6','2','6.5','1.5','2']);
    const adminEditedCashier = (await as(admin,'select opening,received,spent,remaining from public.staff_daily_money_summary($1,$2) where balance_type_id=$3',[today,customShift,customType])).rows[0];
    assert.deepEqual(adminEditedCashier,{opening:'6.00',received:'2.00',spent:'1.50',remaining:'6.50'});
    assert.equal((await as(admin,'select actual_closing from public.device_shift_balances where shift_id=$1 and balance_type_id=$2',[customShift,customType])).rows[0].actual_closing,'6.50');
    assert.equal((await as(admin,'select amount from public.cashier_transfer_totals($1) where device_id=$2 and balance_type_id=$3',[today,device3,customType])).rows[0].amount,'2.00');
    // Unassigned (open) device shifts: confirmer sends to any device before a cashier claims it,
    // admin can edit and accept differences while unclaimed, then cashier can claim it cleanly.
    const openDevice = (await as(admin,"select public.add_device('Open Device') as id")).rows[0].id;
    await as(confirmer,'select public.record_device_allocation($1,$2,$3,$4,$5,$6)',[id(105),openDevice,'night',today,type,'25']);
    const unclaimedRow = (await as(admin,'select cashier_id,amount from public.cashier_transfer_totals($1) where device_id=$2 and balance_type_id=$3',[today,openDevice,type])).rows[0];
    assert.deepEqual(unclaimedRow,{cashier_id:null,amount:'25.00'});
    const unclaimedShiftId = (await as(admin,'select id from public.device_shifts where device_id=$1 and business_date=$2 and period=$3',[openDevice,today,'night'])).rows[0].id;
    await as(admin,'select public.admin_edit_staff_report($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[today,'night',null,unclaimedShiftId,type,'10','20','18','12','20']);
    assert.deepEqual(
      (await as(admin,'select actor_id,opening,received,spent,remaining from public.staff_daily_money_summary($1,$2) where balance_type_id=$3',[today,unclaimedShiftId,type])).rows,
      [{actor_id:null,opening:'10.00',received:'20.00',spent:'12.00',remaining:'18.00'}],
    );
    assert.equal((await as(admin,'select amount from public.cashier_transfer_totals($1) where device_id=$2 and balance_type_id=$3',[today,openDevice,type])).rows[0].amount,'20.00');
    await as(admin,'select public.admin_edit_staff_report($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[today,'night',null,unclaimedShiftId,type,'10','25','20','12','25']);
    assert.equal((await as(admin,'select amount from public.cashier_transfer_totals($1) where device_id=$2 and balance_type_id=$3',[today,openDevice,type])).rows[0].amount,'25.00');
    await as(admin,'select public.admin_accept_report_difference($1,$2,$3,$4,$5,$6)',[today,'night','cashier',null,unclaimedShiftId,type]);
    assert.equal((await as(admin,'select count(*)::int as count from public.accepted_report_differences where shift_id=$1 and person_id is null and balance_type_id=$2',[unclaimedShiftId,type])).rows[0].count,1);
    await as(admin,'select public.admin_toggle_report_strikethrough($1,$2,$3,$4,$5,$6,$7)',[today,'morning','confirmer',confirmer,null,type,true]);
    assert.equal((await as(admin,'select count(*)::int as count from public.struck_report_rows where person_id=$1 and balance_type_id=$2',[confirmer,type])).rows[0].count,1);
    await as(admin,'select public.admin_toggle_report_strikethrough($1,$2,$3,$4,$5,$6,$7)',[today,'morning','confirmer',confirmer,null,type,false]);
    assert.equal((await as(admin,'select count(*)::int as count from public.struck_report_rows where person_id=$1 and balance_type_id=$2',[confirmer,type])).rows[0].count,0);
    await as(admin,'select public.admin_toggle_report_strikethrough($1,$2,$3,$4,$5,$6,$7)',[today,'night','cashier',null,unclaimedShiftId,type,true]);
    assert.equal((await as(admin,'select count(*)::int as count from public.struck_report_rows where shift_id=$1 and balance_type_id=$2',[unclaimedShiftId,type])).rows[0].count,1);
    await assert.rejects(as(confirmer,'select public.admin_toggle_report_strikethrough($1,$2,$3,$4,$5,$6,$7)',[today,'morning','confirmer',confirmer,null,type,true]),/Not allowed/);
    const openShiftId = (await as(cashier,'select public.start_open_cashier_shift($1,$2,$3) as id',[openDevice,'night',today])).rows[0].id;
    assert.equal(openShiftId,unclaimedShiftId);
    const claimedRow = (await as(admin,'select cashier_id,amount from public.cashier_transfer_totals($1) where device_id=$2 and balance_type_id=$3',[today,openDevice,type])).rows[0];
    assert.deepEqual(claimedRow,{cashier_id:cashier,amount:'25.00'});
    assert.deepEqual(
      (await as(admin,'select actor_id,opening,received,spent,remaining from public.staff_daily_money_summary($1,$2) where balance_type_id=$3',[today,unclaimedShiftId,type])).rows,
      [{actor_id:cashier,opening:'10.00',received:'25.00',spent:'12.00',remaining:'20.00'}],
    );
    const secondCashier = id(106);
    await db.exec(`insert into auth.users(id) values ('${secondCashier}'); insert into public.profiles(id,company_id,full_name,email,role) values ('${secondCashier}','${company}','Second Cashier','cashier2@example.test','cashier');`);
    await assert.rejects(as(secondCashier,'select public.start_open_cashier_shift($1,$2,$3)',[openDevice,'night',today]),/already been claimed/);
  } finally { await db.close(); }
});
