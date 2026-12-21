import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('confirmer and cashier report separate opening and closing balances visible to admin', async () => {
  const db = new PGlite();
  try {
    await db.exec("create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; create role authenticated; create role anon; create role service_role bypassrls; grant usage on schema auth to authenticated,service_role; create schema storage; create table storage.buckets(id text primary key,name text not null,public boolean,file_size_limit integer,allowed_mime_types text[]);");
    const dir = new URL('../supabase/migrations/', import.meta.url);
    const files = (await readdir(dir)).filter(file => file.endsWith('.sql')).sort();
    await db.exec((await readFile(new URL(files[0], dir), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
    for (const file of files.slice(1)) await db.exec(await readFile(new URL(file, dir), 'utf8'));

    const [admin, confirmer, cashier, outsider, company, otherCompany, moneyType] = Array.from({ length: 7 }, (_, index) => id(index + 1));
    await db.exec(`insert into auth.users(id) values ('${admin}'),('${confirmer}'),('${cashier}'),('${outsider}');
      insert into public.companies(id,name,contact_email,subscription_status) values ('${company}','One','one@example.test','active'),('${otherCompany}','Two','two@example.test','active');
      insert into public.profiles(id,company_id,full_name,email,role) values ('${admin}','${company}','Admin','a@example.test','company_admin'),('${confirmer}','${company}','Confirmer','b@example.test','confirmer'),('${cashier}','${company}','Cashier','c@example.test','cashier'),('${outsider}','${otherCompany}','Outside','d@example.test','cashier');
      insert into public.balance_types(id,company_id,name) values ('${moneyType}','${company}','Naira');`);
    const as = async (user, sql, args = []) => {
      await db.exec(`set role authenticated; set request.jwt.claim.sub='${user}'`);
      try { return await db.query(sql, args); }
      finally { await db.exec('reset role; reset request.jwt.claim.sub'); }
    };
    const device = (await as(admin, "select public.add_device('Device 1') as id")).rows[0].id;
    await as(admin, 'select public.set_confirmer_shift_assignments($1,$2::text[])', [confirmer, ['morning']]);
    assert.deepEqual((await as(confirmer, 'select period from public.confirmer_shift_assignments where confirmer_id=$1', [confirmer])).rows, [{ period: 'morning' }]);
    await assert.rejects(as(cashier, 'select public.set_confirmer_shift_assignments($1,$2::text[])', [confirmer, ['night']]));
    await as(admin, 'select public.set_device_shift_assignment($1,$2,$3)', [device, cashier, 'morning']);
    const save = (user, deviceId, opening, closing) => as(user,
      'select public.save_reported_shift_balances($1,$2,$3,$4::jsonb)',
      ['2026-11-03', 'morning', deviceId, JSON.stringify([{ balance_type_id: moneyType, opening_amount: opening, closing_amount: closing }])]);
    await save(confirmer, null, '2181153.62', '2178162.62');
    await save(cashier, device, '6000000.00', '5999000.00');
    const rows = (await as(admin, 'select actor_id,device_id,opening_amount,closing_amount from public.reported_shift_balances order by actor_id')).rows;
    assert.deepEqual(rows, [
      { actor_id: confirmer, device_id: null, opening_amount: '2181153.62', closing_amount: '2178162.62' },
      { actor_id: cashier, device_id: device, opening_amount: '6000000.00', closing_amount: '5999000.00' },
    ]);
    await save(cashier, device, '6000000.00', '5998000.00');
    assert.equal((await as(admin, 'select closing_amount from public.reported_shift_balances where actor_id=$1', [cashier])).rows[0].closing_amount, '5998000.00');
    await assert.rejects(save(admin, null, '1', '1'));
    await assert.rejects(save(outsider, device, '1', '1'));
    assert.equal((await as(cashier, 'select count(*)::int as count from public.reported_shift_balances')).rows[0].count, 1);
    const unusedType = id(99);
    await db.query('insert into public.balance_types(id,company_id,name) values ($1,$2,$3)', [unusedType, company, 'Unused']);
    assert.equal((await db.query('delete from public.balance_types where id=$1 returning id', [unusedType])).rows.length, 1);
    await assert.rejects(db.query('delete from public.balance_types where id=$1', [moneyType]), /foreign key/);
  } finally { await db.close(); }
});
