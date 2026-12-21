import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [admin, confirmer, cashier, outsider, company, otherCompany, type, funding, key] = Array.from({ length: 9 }, (_, i) => id(i + 1));

test('dated limits and idempotent allocations preserve earlier and later balances', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; create role authenticated; create role anon; create role service_role bypassrls; grant usage on schema auth to authenticated,service_role; create schema storage; create table storage.buckets(id text primary key,name text not null,public boolean,file_size_limit integer,allowed_mime_types text[]);`);
    const directory = new URL('../supabase/migrations/', import.meta.url);
    const names = (await readdir(directory)).filter(name => name.endsWith('.sql') && name <= '202612200022_admin_confirmer_initial_balance.sql').sort();
    await db.exec((await readFile(new URL(names[0], directory), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
    for (const name of names.slice(1)) await db.exec(await readFile(new URL(name, directory), 'utf8'));
    await db.exec(`insert into auth.users(id) values ('${admin}'),('${confirmer}'),('${cashier}'),('${outsider}');
      insert into public.companies(id,name,contact_email,subscription_status,subscription_starts_on,subscription_ends_on) values ('${company}','Test Company','a@example.test','active','2020-01-01','2099-01-01'),('${otherCompany}','Other Company','b@example.test','active','2020-01-01','2099-01-01');
      insert into public.profiles(id,company_id,full_name,email,role) values ('${admin}','${company}','Admin','a@example.test','company_admin'),('${confirmer}','${company}','Confirmer','b@example.test','confirmer'),('${cashier}','${company}','Cashier','c@example.test','cashier'),('${outsider}','${otherCompany}','Other','d@example.test','confirmer');
      insert into public.balance_types(id,company_id,name) values ('${type}','${company}','Naira');`);
    const as = async (actor, sql, args=[]) => { await db.exec(`set role authenticated; set request.jwt.claim.sub='${actor}'`); try { return await db.query(sql,args); } finally { await db.exec('reset role; reset request.jwt.claim.sub'); } };
    await as(admin, `select public.admin_set_confirmer_initial_balance('${confirmer}','${type}',6)`);
    await as(admin, `insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('${funding}','${company}','${confirmer}','${type}','2026-12-22',3,'${admin}')`);
    await as(confirmer, `select public.transfer_answer('funding','${funding}',3,'confirmed','')`);
    const device=(await as(admin,"select public.add_device('Test device') as id")).rows[0].id;
    const assignment=(await as(admin,`select public.set_device_shift_assignment('${device}','${cashier}','morning') as id`)).rows[0].id;
    const limits=async date => (await as(confirmer,'select * from public.confirmer_allocation_limits($1)',[date])).rows[0];
    assert.deepEqual(await limits('2026-12-21'), { balance_type_id:type,on_date:'6.00',safe_available:'6.00',current_available:'9.00' });
    const adminBalance=(await as(admin,'select available from public.admin_confirmer_balances($1) where confirmer_id=$2 and balance_type_id=$3',['2026-12-21',confirmer,type])).rows[0].available;
    assert.equal(adminBalance, (await limits('2026-12-21')).on_date);
    const allocate=(request,amount,date='2026-12-21') => as(confirmer, 'select public.record_assigned_allocation_v2($1,$2,$3,null,$4,$5,$6,$7) as id', [request,assignment,date,type,amount,'Test','']);
    await assert.rejects(allocate(id(90),'7.00'),/Insufficient available balance for this business date/);
    await assert.rejects(allocate(id(91),'1.999'),/Invalid amount precision/);
    await assert.rejects(allocate(id(92),'-1.00'),/Invalid amount precision/);
    const first=(await allocate(key,'5.00')).rows[0].id;
    assert.equal((await allocate(key,'5.00')).rows[0].id,first);
    await assert.rejects(allocate(key,'4.00'),/already used with different details/);
    assert.equal((await as(confirmer,`select count(*)::int as n from public.allocations where id='${first}'`)).rows[0].n,1);
    assert.equal((await limits('2026-12-21')).safe_available,'1.00');
    // A later low point is binding even when the selected-date balance is higher.
    const laterType=id(98), laterFunding=id(99);
    await db.exec(`insert into public.balance_types(id,company_id,name) values ('${laterType}','${company}','Later balance')`);
    await as(admin, `select public.admin_set_confirmer_initial_balance('${confirmer}','${laterType}',6)`);
    await as(admin, `insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('${laterFunding}','${company}','${confirmer}','${laterType}','2026-12-22',3,'${admin}')`);
    await as(confirmer, `select public.transfer_answer('funding','${laterFunding}',3,'confirmed','')`);
    await as(confirmer,'select public.record_assigned_allocation_v2($1,$2,$3,null,$4,$5,$6,$7)',[id(94),assignment,'2026-12-22',laterType,'8.00','','']);
    const laterLimit=(await as(confirmer,'select * from public.confirmer_allocation_limits($1) where balance_type_id=$2',['2026-12-21',laterType])).rows[0];
    assert.equal(laterLimit.on_date,'6.00');
    assert.equal(laterLimit.safe_available,'1.00');
    await assert.rejects(as(confirmer,'select public.record_assigned_allocation_v2($1,$2,$3,null,$4,$5,$6,$7)',[id(95),assignment,'2026-12-21',laterType,'2.00','','']),/Insufficient available balance for this business date/);
    await assert.rejects(as(outsider,'select public.record_assigned_allocation_v2($1,$2,$3,null,$4,$5,$6,$7)',[id(93),assignment,'2026-12-21',type,'1.00','','']));
    await assert.rejects(as(confirmer,`insert into public.allocations(company_id,cashier_id,business_date,balance_type_id,amount,created_by) values ('${company}','${cashier}','2026-12-21','${type}',1,'${confirmer}')`));
    // Reproduce the Voda dates and amounts with synthetic records. The older
    // current-balance guard could count the later funding for a backdated send.
    const voda=id(101), vodaFunding=id(102), futureFunding=id(103);
    await db.exec(`insert into public.balance_types(id,company_id,name) values ('${voda}','${company}','Voda test')`);
    await as(admin, `select public.admin_set_confirmer_initial_balance('${confirmer}','${voda}',3000)` );
    for (const [fid, date, amount] of [[vodaFunding,'2026-12-16',8889900],[futureFunding,'2026-12-20',1000]]) {
      await as(admin,`insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('${fid}','${company}','${confirmer}','${voda}','${date}',${amount},'${admin}')`);
      await as(confirmer,`select public.transfer_answer('funding','${fid}',${amount},'confirmed','')`);
    }
    await as(confirmer,'select public.record_assigned_allocation_v2($1,$2,$3,null,$4,$5,$6,$7)',[id(104),assignment,'2026-12-16',voda,'1000.00','','']);
    const vodaLimit=(await as(confirmer,'select * from public.confirmer_allocation_limits($1) where balance_type_id=$2',['2026-12-16',voda])).rows[0];
    assert.equal(vodaLimit.on_date,'8891900.00');
    assert.equal(vodaLimit.current_available,'8892900.00');
    await assert.rejects(as(confirmer,'select public.record_assigned_allocation_v2($1,$2,$3,null,$4,$5,$6,$7)',[id(105),assignment,'2026-12-16',voda,'8892900.00','jhghg','']),/Insufficient available balance for this business date/);
  } finally { await db.close(); }
});
