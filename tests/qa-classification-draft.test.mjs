import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('draft QA classification is company-scoped, admin-only and append-only', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; create role authenticated; create role anon; create role service_role bypassrls; grant usage on schema auth to authenticated,service_role; create schema storage; create table storage.buckets(id text primary key,name text not null,public boolean,file_size_limit integer,allowed_mime_types text[]);`);
    const dir = new URL('../supabase/migrations/', import.meta.url);
    const names = (await readdir(dir)).filter(name => name.endsWith('.sql')).sort();
    await db.exec((await readFile(new URL(names[0], dir), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
    for (const name of names.slice(1)) await db.exec(await readFile(new URL(name, dir), 'utf8'));
    await db.exec(await readFile(new URL('../supabase/drafts/qa_classification.sql', import.meta.url), 'utf8'));
    await db.exec('grant execute on function public.draft_classify_qa_record(text,uuid,text) to authenticated');
    const a='30000000-0000-4000-8000-000000000001', b='30000000-0000-4000-8000-000000000002', c='30000000-0000-4000-8000-000000000003';
    const co='30000000-0000-4000-8000-000000000004', other='30000000-0000-4000-8000-000000000005', type='30000000-0000-4000-8000-000000000006', funding='30000000-0000-4000-8000-000000000007';
    await db.exec(`insert into auth.users(id) values ('${a}'),('${b}'),('${c}');
      insert into public.companies(id,name,contact_email,subscription_status,subscription_starts_on,subscription_ends_on) values ('${co}','One','one@example.test','active','2020-01-01','2099-01-01'),('${other}','Two','two@example.test','active','2020-01-01','2099-01-01');
      insert into public.profiles(id,company_id,full_name,email,role) values ('${a}','${co}','Admin','a@example.test','company_admin'),('${b}','${co}','Confirmer','b@example.test','confirmer'),('${c}','${other}','Other admin','c@example.test','company_admin');
      insert into public.balance_types(id,company_id,name) values ('${type}','${co}','Naira');
      insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,reference,created_by) values ('${funding}','${co}','${b}','${type}','2026-12-20',1,'QA','${a}');`);
    const as = async (actor, sql, args=[]) => {
      await db.exec(`set role authenticated; set request.jwt.claim.sub='${actor}'`);
      try { return await db.query(sql,args); } finally { await db.exec('reset role; reset request.jwt.claim.sub'); }
    };
    const classify=(actor,kind,id,reason) => as(actor,'select public.draft_classify_qa_record($1,$2,$3)',[kind,id,reason]);
    await assert.rejects(classify(b,'funding',funding,'QA'));
    await assert.rejects(classify(c,'funding',funding,'QA'));
    await assert.rejects(classify(a,'funding',funding,' '));
    await assert.rejects(classify(a,'unknown',funding,'QA'));
    await classify(a,'funding',funding,'Confirmed test transfer');
    await assert.rejects(classify(a,'funding',funding,'Again'));
    assert.equal((await as(a,'select * from public.qa_record_classifications')).rows.length,1);
    assert.equal((await as(c,'select * from public.qa_record_classifications')).rows.length,0);
    await assert.rejects(as(a,'delete from public.qa_record_classifications'));
    await assert.rejects(db.query('delete from public.qa_record_classifications'));
    assert.equal((await db.query(`select count(*)::int as n from public.audit_events where action='qa.classified' and subject_id=$1`,[funding])).rows[0].n,1);
    assert.equal((await db.query('select count(*)::int as n from public.fundings where id=$1',[funding])).rows[0].n,1);
  } finally { await db.close(); }
});
