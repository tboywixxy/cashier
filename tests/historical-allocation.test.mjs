import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const id = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [admin, confirmer, cashier, company, type, funding1, funding2] = Array.from({ length: 7 }, (_, i) => id(i + 1));

test('the pre-reservation shift flow permitted the observed over-allocation pattern', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; create role authenticated; create role anon; create role service_role bypassrls; grant usage on schema auth to authenticated,service_role; create schema storage; create table storage.buckets(id text primary key,name text not null,public boolean,file_size_limit integer,allowed_mime_types text[]);`);
    const dir = new URL('../supabase/migrations/', import.meta.url);
    const names = (await readdir(dir)).filter(name => name.endsWith('.sql') && name <= '202612160004_simple_shift_flow.sql').sort();
    await db.exec((await readFile(new URL(names[0], dir), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
    for (const name of names.slice(1)) await db.exec(await readFile(new URL(name, dir), 'utf8'));
    await db.exec(`insert into auth.users(id) values ('${admin}'),('${confirmer}'),('${cashier}');
      insert into public.companies(id,name,contact_email,subscription_status,subscription_starts_on,subscription_ends_on) values ('${company}','Historic test','qa@example.test','active','2020-01-01','2099-01-01');
      insert into public.profiles(id,company_id,full_name,email,role) values ('${admin}','${company}','Admin','admin@example.test','company_admin'),('${confirmer}','${company}','Confirmer','confirmer@example.test','confirmer'),('${cashier}','${company}','Cashier','cashier@example.test','cashier');
      insert into public.balance_types(id,company_id,name) values ('${type}','${company}','Voda test');`);
    const as=async(actor,sql) => { await db.exec(`set role authenticated; set request.jwt.claim.sub='${actor}'`); try { return await db.query(sql); } finally { await db.exec('reset role; reset request.jwt.claim.sub'); } };
    const device=(await as(admin,"select public.add_device('Historic test device') as id")).rows[0].id;
    const shift=(await as(admin,`select public.assign_device_shift('${device}','${cashier}','2026-12-16','morning') as id`)).rows[0].id;
    for (const [fid,amount] of [[funding1,3000],[funding2,8889900]]) {
      await as(admin,`insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('${fid}','${company}','${confirmer}','${type}','2026-12-16',${amount},'${admin}')`);
      await as(confirmer,`insert into public.receipts(company_id,funding_id,business_date,balance_type_id,amount,created_by) values ('${company}','${fid}','2026-12-16','${type}',${amount},'${confirmer}')`);
    }
    const allocate = amount => as(confirmer,`insert into public.allocations(company_id,cashier_id,business_date,balance_type_id,amount,created_by,device_shift_id) values ('${company}','${cashier}','2026-12-16','${type}',${amount},'${confirmer}','${shift}')`);
    await allocate(1000);
    assert.equal((await as(confirmer,`select available from public.confirmer_available() where balance_type_id='${type}'`)).rows[0].available,'8891900.00');
    await allocate(8892900);
    assert.equal((await as(confirmer,`select available from public.confirmer_available() where balance_type_id='${type}'`)).rows[0].available,'-1000.00');
  } finally { await db.close(); }
});
