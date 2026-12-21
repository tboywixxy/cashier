import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [admin, confirmer, cashier, otherAdmin, otherConfirmer, inactiveConfirmer, company, otherCompany, type, otherType, inactiveType, platform] = Array.from({ length: 12 }, (_, i) => id(i + 1));

test('historical initial-balance migration allowed only the company admin to set a balance, without changing history', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; create role authenticated; create role anon; create role service_role bypassrls; grant usage on schema auth to authenticated,service_role; create schema storage; create table storage.buckets(id text primary key,name text not null,public boolean,file_size_limit integer,allowed_mime_types text[]);`);
    const dir = new URL('../supabase/migrations/', import.meta.url);
    const files = (await readdir(dir)).filter(name => name.endsWith('.sql') && name <= '202612200025_staff_daily_reports.sql').sort();
    await db.exec((await readFile(new URL(files[0], dir), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
    for (const file of files.slice(1)) await db.exec(await readFile(new URL(file, dir), 'utf8'));
    await db.exec(`insert into auth.users(id) values ('${admin}'),('${confirmer}'),('${cashier}'),('${otherAdmin}'),('${otherConfirmer}'),('${inactiveConfirmer}'),('${platform}');
      insert into public.companies(id,name,contact_email,subscription_status) values ('${company}','Company A','a@example.test','active'),('${otherCompany}','Company B','b@example.test','active');
      insert into public.profiles(id,company_id,full_name,email,role,active) values
      ('${admin}','${company}','Admin','admin@example.test','company_admin',true),('${confirmer}','${company}','Confirmer','confirmer@example.test','confirmer',true),
      ('${cashier}','${company}','Cashier','cashier@example.test','cashier',true),('${otherAdmin}','${otherCompany}','Other admin','other@example.test','company_admin',true),
      ('${otherConfirmer}','${otherCompany}','Other confirmer','otherconf@example.test','confirmer',true),('${inactiveConfirmer}','${company}','Inactive','inactive@example.test','confirmer',false),('${platform}',null,'Platform','platform@example.test','platform_admin',true);
      insert into public.balance_types(id,company_id,name,active) values ('${type}','${company}','Naira',true),('${otherType}','${otherCompany}','Other',true),('${inactiveType}','${company}','Inactive',false);`);
    const as = async (user, statement, params = []) => { await db.exec(`set role authenticated; set request.jwt.claim.sub='${user}'`); try { return await db.query(statement, params); } finally { await db.exec('reset role; reset request.jwt.claim.sub'); } };
    const set = (user, target, balanceType, amount) => as(user, 'select public.admin_set_confirmer_initial_balance($1,$2,$3)', [target, balanceType, amount]);
    for (const user of [confirmer, cashier, otherAdmin, platform]) await assert.rejects(set(user, confirmer, type, '10.00'));
    await assert.rejects(as(confirmer, 'select public.set_confirmer_initial_balance($1,$2)', [type, '10.00']));
    await assert.rejects(as(confirmer, 'insert into public.confirmer_initial_balances(company_id,confirmer_id,balance_type_id,amount,created_by) values ($1,$2,$3,$4,$2)', [company, confirmer, type, '10.00']));
    for (const [target, balanceType, amount] of [[otherConfirmer,type,'1'],[inactiveConfirmer,type,'1'],[cashier,type,'1'],[confirmer,otherType,'1'],[confirmer,inactiveType,'1'],[confirmer,type,'-1'],[confirmer,type,'1.001'],[confirmer,type,'NaN'],[confirmer,type,'1000000000000000000']]) await assert.rejects(set(admin, target, balanceType, amount));
    assert.equal((await db.query('select count(*)::int as n from public.confirmer_initial_balances')).rows[0].n, 0);
    await set(admin, confirmer, type, '12.50');
    await assert.rejects(set(admin, confirmer, type, '10.00'));
    const saved = (await as(admin, 'select confirmer_id,created_by,amount from public.confirmer_initial_balances_app where balance_type_id=$1', [type])).rows[0];
    assert.deepEqual(saved, { confirmer_id: confirmer, created_by: admin, amount: '12.50' });
    const balance = (await as(confirmer, 'select initial,available from public.confirmer_available() where balance_type_id=$1', [type])).rows[0];
    assert.deepEqual(balance, { initial: '12.50', available: '12.50' });
    const audit = (await as(admin, `select actor_id,affected_actor_id from public.audit_events where action='transfer.initial_balance_set'`)).rows;
    assert.deepEqual(audit, [{ actor_id: admin, affected_actor_id: confirmer }]);
  } finally { await db.close(); }
});
