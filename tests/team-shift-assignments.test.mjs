import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('team shift edit assigns both periods and removes deselected periods atomically', async () => {
  const db = new PGlite();
  try {
    await db.exec("create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; create role authenticated; create role anon; create role service_role bypassrls; grant usage on schema auth to authenticated,service_role; create schema storage; create table storage.buckets(id text primary key,name text not null,public boolean,file_size_limit integer,allowed_mime_types text[]);");
    const dir = new URL('../supabase/migrations/', import.meta.url);
    const files = (await readdir(dir)).filter(file => file.endsWith('.sql')).sort();
    await db.exec((await readFile(new URL(files[0], dir), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
    for (const file of files.slice(1)) await db.exec(await readFile(new URL(file, dir), 'utf8'));

    const [admin, cashier, secondCashier, outsider, company, secondCompany] = Array.from({ length: 6 }, (_, index) => id(index + 1));
    await db.exec(`insert into auth.users(id) values ('${admin}'),('${cashier}'),('${secondCashier}'),('${outsider}');
      insert into public.companies(id,name,contact_email,subscription_status) values ('${company}','One','one@example.test','active'),('${secondCompany}','Two','two@example.test','active');
      insert into public.profiles(id,company_id,full_name,email,role) values ('${admin}','${company}','Admin','a@example.test','company_admin'),('${cashier}','${company}','Cashier','c@example.test','cashier'),('${secondCashier}','${company}','Other cashier','d@example.test','cashier'),('${outsider}','${secondCompany}','Outside','o@example.test','company_admin');`);
    const as = async (user, sql, args = []) => {
      await db.exec(`set role authenticated; set request.jwt.claim.sub='${user}'`);
      try { return await db.query(sql, args); }
      finally { await db.exec('reset role; reset request.jwt.claim.sub'); }
    };
    const device = (await as(admin, "select public.add_device('Device 1') as id")).rows[0].id;
    const slots = periods => periods.map(period => ({ device_id: device, period }));
    const save = (user, target, periods) => as(user, 'select public.set_cashier_shift_assignments($1,$2::jsonb)', [target, JSON.stringify(slots(periods))]);
    await save(admin, cashier, ['morning', 'night']);
    const assigned = () => as(admin, 'select period,cashier_id from public.device_shift_assignments where device_id=$1 order by period', [device]);
    assert.deepEqual((await assigned()).rows, [{ period: 'morning', cashier_id: cashier }, { period: 'night', cashier_id: cashier }]);
    await save(admin, cashier, ['night']);
    assert.deepEqual((await assigned()).rows, [{ period: 'night', cashier_id: cashier }]);
    await save(admin, secondCashier, ['night']);
    assert.deepEqual((await assigned()).rows, [{ period: 'night', cashier_id: secondCashier }]);
    await assert.rejects(save(cashier, cashier, ['morning']));
    await assert.rejects(save(outsider, cashier, ['morning']));
    await assert.rejects(save(admin, cashier, ['morning', 'bad']));
    assert.deepEqual((await assigned()).rows, [{ period: 'night', cashier_id: secondCashier }]);
  } finally { await db.close(); }
});
