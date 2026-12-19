import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { deleteAuthAccounts } from "../src/lib/delete-auth-accounts.mjs";

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [platform, adminA, adminA2, adminB, cashierA, confirmerA, cashierB, companyA, companyB, typeA, fundingA, allocationA] = Array.from({ length: 12 }, (_, i) => id(i + 1));

test("account deletion enforces scope, revokes outstanding sessions, preserves history, and supports retry", async t => {
  const db = new PGlite();
  try {
    await db.exec(`
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create role authenticated;
      create role anon;
      create role service_role bypassrls;
      grant usage on schema auth to authenticated, service_role;
      create schema storage;
      create table storage.buckets(id text primary key,name text not null,public boolean,file_size_limit integer,allowed_mime_types text[]);
    `);
    const directory = new URL("../supabase/migrations/", import.meta.url);
    const migrations = (await readdir(directory)).filter(name => name.endsWith(".sql")).sort();
    await db.exec((await readFile(new URL(migrations[0], directory), "utf8")).replace("create extension if not exists pgcrypto;", ""));
    await db.exec(`
      insert into auth.users(id) values ${[platform, adminA, adminA2, adminB, cashierA, confirmerA, cashierB].map(value => `('${value}')`).join(",")};
      insert into public.companies(id,name,contact_email) values ('${companyA}','Alpha Company','alpha@example.test'),('${companyB}','Beta Company','beta@example.test');
      insert into public.profiles(id,company_id,full_name,email,role) values
        ('${platform}',null,'Platform Admin','platform@example.test','platform_admin'),
        ('${adminA}','${companyA}','Admin Alpha','admin@example.test','company_admin'),
        ('${adminA2}','${companyA}','Second Admin','second@example.test','company_admin'),
        ('${adminB}','${companyB}','Admin Beta','beta@example.test','company_admin'),
        ('${cashierA}','${companyA}','Cashier Alpha','cashier@example.test','cashier'),
        ('${confirmerA}','${companyA}','Confirmer Alpha','confirmer@example.test','confirmer'),
        ('${cashierB}','${companyB}','Cashier Beta','cashier-beta@example.test','cashier');
      insert into public.balance_types(id,company_id,name) values ('${typeA}','${companyA}','Naira');
      insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by)
        values ('${fundingA}','${companyA}','${confirmerA}','${typeA}',current_date,100,'${adminA}');
      insert into public.allocations(id,company_id,cashier_id,balance_type_id,business_date,amount,created_by)
        values ('${allocationA}','${companyA}','${cashierA}','${typeA}',current_date,50,'${confirmerA}');
    `);
    for (const name of migrations.slice(1)) await db.exec(await readFile(new URL(name, directory), "utf8"));
    async function as(actor, sql, args = [], role = "authenticated") {
      await db.exec(`set role ${role}; set request.jwt.claim.sub='${actor ?? ""}';`);
      try { return await db.query(sql, args); }
      finally { await db.exec("reset role; reset request.jwt.claim.sub;"); }
    }
    const preview = async (actor, kind, target) => (await as(actor, "select public.preview_account_deletion($1,$2) as result", [kind, target])).rows[0].result;
    const request = async (actor, kind, target, confirmation, expected) => (await as(actor, "select public.request_account_deletion($1,$2,$3,$4::uuid[]) as result", [kind, target, confirmation, expected])).rows[0].result;
    const finish = async (job, user) => (await as(null, "select public.complete_account_deletion($1,$2) as result", [job, user], "service_role")).rows[0].result;
    await t.test("only active admins can edit their own display name", async () => {
      await as(adminA, "select public.update_admin_profile($1)", ["Updated Admin"]);
      await as(platform, "select public.update_admin_profile($1)", ["Updated Platform"]);
      assert.equal((await db.query("select full_name from public.profiles where id=$1", [adminA])).rows[0].full_name, "Updated Admin");
      assert.equal((await db.query("select full_name from public.profiles where id=$1", [platform])).rows[0].full_name, "Updated Platform");
      await assert.rejects(as(cashierA, "select public.update_admin_profile('Cashier Change')"), /Not allowed/);
      await assert.rejects(as(adminA, "select public.update_admin_profile(' ')"), /Full name must be/);
      await assert.rejects(as(adminA, "update public.profiles set full_name='Another Admin' where id=$1", [adminA2]), /permission denied/);
      await db.query("update public.profiles set full_name='Admin Alpha' where id=$1", [adminA]);
      await db.query("update public.profiles set full_name='Platform Admin' where id=$1", [platform]);
    });
    const originalFunding = (await db.query("select * from public.fundings")).rows;
    const originalAllocation = (await db.query("select * from public.allocations")).rows;

    await t.test("roles cannot delete themselves, admins, platform accounts, or another tenant", async () => {
      for (const [actor, kind, target] of [
        [cashierA, "staff", confirmerA], [confirmerA, "staff", cashierA],
        [adminA, "staff", adminA], [adminA, "staff", adminA2], [adminA, "staff", platform],
        [adminA, "staff", cashierB], [adminA, "company", companyA], [platform, "staff", cashierA],
      ]) await assert.rejects(preview(actor, kind, target));
      assert.equal((await db.query("select count(*)::int as n from public.account_deletion_requests")).rows[0].n, 0);
      assert.equal((await preview(adminA, "staff", confirmerA)).members[0].role, "confirmer");
      await assert.rejects(as(adminA, "select public.complete_account_deletion($1,null)", [id(999)]), /permission denied/);
      await assert.rejects(as(adminA, "update public.profiles set deleted_at=now()"), /permission denied/);
    });

    let staffJob;
    await t.test("confirmation and target tampering cause no writes; staff deletion is idempotent", async () => {
      await assert.rejects(request(adminA, "staff", cashierA, "wrong", [cashierA]), /confirmation does not match/);
      await assert.rejects(request(adminA, "staff", cashierA, "cashier@example.test", [cashierA, cashierB]), /team has changed/);
      assert.equal((await db.query("select active from public.profiles where id=$1", [cashierA])).rows[0].active, true);
      staffJob = await request(adminA, "staff", cashierA, "cashier@example.test", [cashierA]);
      assert.deepEqual(staffJob.user_ids, [cashierA]);
      assert.equal(staffJob.completed, false);
      assert.equal((await request(adminA, "staff", cashierA, "cashier@example.test", [cashierA])).id, staffJob.id);
      await assert.rejects(finish(staffJob.id, cashierB), /outside this deletion request/);
    });

    await t.test("old JWTs cannot read own records or invoke definer RPCs after deletion", async () => {
      const actor = (await db.query("select active,deleted_at from public.profiles where id=$1", [cashierA])).rows[0];
      assert.equal(actor.active, false);
      assert.ok(actor.deleted_at);
      // Depending on the query plan, a restrictive policy returns no rows or
      // app_role raises. Both must deny all records, including own-row policies.
      for (const table of ["profiles", "allocations", "allocations_app", "audit_events"]) {
        try { assert.equal((await as(cashierA, `select * from public.${table}`)).rows.length, 0); }
        catch (error) { assert.match(error.message, /deleted|not active/); }
      }
      await assert.rejects(as(cashierA, "select public.my_allocation_senders()"), /deleted/);
      await assert.rejects(as(cashierA, "select public.cashier_report_limits(current_date)"), /deleted/);
      const seenBefore = (await db.query("select last_seen_at from public.profiles where id=$1", [cashierA])).rows[0];
      await as(cashierA, "select public.touch_profile()"); // An inactive account updates no rows.
      assert.deepEqual((await db.query("select last_seen_at from public.profiles where id=$1", [cashierA])).rows[0], seenBefore);
      await assert.rejects(db.query("update public.profiles set active=true where id=$1", [cashierA]), /cannot be restored/);
      const coverage = (await db.query(`select count(*)::int as n from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='public' and c.relkind='r' and c.relrowsecurity
        and not exists(select 1 from pg_policy p where p.polrelid=c.oid and p.polname='account_must_be_enabled' and not p.polpermissive)`)).rows[0];
      assert.equal(coverage.n, 0);
    });

    await t.test("completion preserves historical names, roles, company links and immutable financial rows", async () => {
      assert.equal(await finish(staffJob.id, cashierA), true);
      assert.equal(await finish(staffJob.id, cashierA), true);
      const state = (await as(adminA, "select public.account_deletion_state() as state")).rows[0].state;
      assert.deepEqual(state.staff, [{ id: cashierA, completed: true }]);
      const old = (await db.query("select full_name,role,company_id from public.profiles where id=$1", [cashierA])).rows[0];
      assert.deepEqual(old, { full_name: "Cashier Alpha", role: "cashier", company_id: companyA });
      assert.deepEqual((await db.query("select * from public.fundings")).rows, originalFunding);
      assert.deepEqual((await db.query("select * from public.allocations")).rows, originalAllocation);
      assert.equal((await db.query("select count(*)::int as n from public.audit_events where action='staff.deleted'")).rows[0].n, 1);
      await assert.rejects(db.query("delete from public.allocations where id=$1", [allocationA]), /immutable/);
    });

    let companyJob;
    await t.test("company deletion requires a fresh member list and includes every admin and role", async () => {
      const old = await preview(platform, "company", companyA);
      assert.deepEqual(new Set(old.target_ids), new Set([adminA, adminA2, confirmerA]));
      // A fresh invitation after preview must be reviewed before deletion.
      await db.query("insert into auth.users(id) values ($1)", [id(90)]);
      await db.query("insert into public.profiles(id,company_id,full_name,email,role) values ($1,$2,'New Cashier','new@example.test','cashier')", [id(90), companyA]);
      await assert.rejects(request(platform, "company", companyA, "Alpha Company", old.target_ids), /team has changed/);
      assert.equal((await db.query("select deleted_at from public.companies where id=$1", [companyA])).rows[0].deleted_at, null);
      const current = await preview(platform, "company", companyA);
      companyJob = await request(platform, "company", companyA, "Alpha Company", current.target_ids);
      assert.deepEqual(new Set(companyJob.user_ids), new Set([adminA, adminA2, confirmerA, id(90)]));
      assert.equal((await db.query("select count(*)::int as n from public.profiles where company_id=$1 and active", [companyA])).rows[0].n, 0);
      assert.equal((await as(adminB, "select public.app_account_enabled() as enabled")).rows[0].enabled, true);
      assert.equal((await as(platform, "select * from public.fundings")).rows.length, 0);
      await assert.rejects(as(adminA, "select public.set_company_timezone('UTC')"), /deleted/);
      await db.query("insert into auth.users(id) values ($1)", [id(91)]);
      await assert.rejects(db.query("insert into public.profiles(id,company_id,full_name,email,role) values ($1,$2,'Too Late','late@example.test','cashier')", [id(91), companyA]), /company has been deleted/);
      await assert.rejects(db.query("update public.companies set deleted_at=null where id=$1", [companyA]), /cannot be changed/);
    });

    await t.test("company deletion resumes remaining accounts and finishes with an append-only platform audit", async () => {
      assert.equal(await finish(companyJob.id, adminA), false);
      const current = await preview(platform, "company", companyA);
      const retry = await request(platform, "company", companyA, "Alpha Company", current.target_ids);
      assert.equal(retry.id, companyJob.id);
      assert.equal(retry.user_ids.includes(adminA), false);
      for (const member of retry.user_ids) await finish(companyJob.id, member);
      assert.equal(await finish(companyJob.id, null), true);
      const state = (await as(platform, "select public.account_deletion_state() as state")).rows[0].state;
      assert.deepEqual(state.companies, [{ id: companyA, completed: true }]);
      assert.equal((await db.query("select count(*)::int as n from public.profiles where company_id=$1 and auth_deleted_at is null", [companyA])).rows[0].n, 0);
      assert.equal((await db.query("select count(*)::int as n from public.profiles where company_id=$1 and active", [companyB])).rows[0].n, 2);
      assert.deepEqual((await db.query("select * from public.fundings")).rows, originalFunding);
      assert.deepEqual((await db.query("select * from public.allocations")).rows, originalAllocation);
      assert.equal((await db.query("select count(*)::int as n from public.audit_events where action='company.deleted' and company_id is null")).rows[0].n, 1);
    });
  } finally { await db.close(); }
});

test("Supabase deletion uses irreversible soft deletion, retries partial failures, and never marks failed identities complete", async () => {
  const calls = [];
  let fail = true;
  const admin = {
    auth: { admin: { async deleteUser(user, soft) {
      calls.push(["auth", user, soft]);
      return { error: fail && user === "second" ? { code: "unexpected_failure" } : null };
    } } },
    async rpc(name, args) { calls.push([name, args]); return { data: args.p_user === null, error: null }; },
  };
  await assert.rejects(deleteAuthAccounts(admin, { id: "request", completed: false, user_ids: ["first", "second", "third"] }));
  assert.deepEqual(calls.map(call => call[0]), ["auth", "complete_account_deletion", "auth"]);
  assert.deepEqual(calls[0], ["auth", "first", true]);
  fail = false;
  calls.length = 0;
  assert.equal(await deleteAuthAccounts(admin, { id: "request", completed: false, user_ids: ["second", "third"] }), true);
  assert.equal(calls.some(call => call[0] === "auth" && call[1] === "first"), false);
  calls.length = 0;
  assert.equal(await deleteAuthAccounts(admin, { id: "request", completed: true, user_ids: [] }), true);
  assert.equal(calls.length, 0);
});

test("Auth success without a completion record remains retryable; only user_not_found is treated as already deleted", async () => {
  const calls = [];
  const admin = {
    auth: { admin: { async deleteUser(user, soft) { calls.push([user, soft]); return { error: { code: "user_not_found" } }; } } },
    async rpc() { return { error: { code: "network_failure" } }; },
  };
  await assert.rejects(deleteAuthAccounts(admin, { id: "request", completed: false, user_ids: ["first"] }));
  assert.deepEqual(calls, [["first", true]]);
  admin.rpc = async () => ({ data: true, error: null });
  assert.equal(await deleteAuthAccounts(admin, { id: "request", completed: false, user_ids: ["first"] }), true);
});
