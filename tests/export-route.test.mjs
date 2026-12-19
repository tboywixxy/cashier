import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';
import ts from 'typescript';

function route(actor, rows = []) {
  const filters = [];
  const supabase = { from(table) {
    const query = {
      select() { return query; },
      eq(column, value) { filters.push([table, column, value]); return query; },
      order() { return query; },
      async range(start) { return { data: start ? [] : table === 'fundings_app' ? rows : [], error: null }; },
      async single() { return { data: { name: 'Company' }, error: null }; },
    };
    return query;
  } };
  class ResponseMock {
    constructor(body, init) { this.body = body; this.status = init?.status ?? 200; this.headers = init?.headers; }
    static json(body, init) { return new ResponseMock(body, init); }
  }
  const source = readFileSync(new URL('../src/app/api/export/route.ts', import.meta.url), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const loadedModule = { exports: {} };
  const deps = { 'next/server': { NextResponse: ResponseMock }, '@/lib/auth': { getActor: async () => ({ actor, supabase }) }, '@/lib/validation': { errorMessage: () => 'Export failed' } };
  runInThisContext(`(function(module,exports,require){${js}\n})`)(loadedModule, loadedModule.exports, name => { if (!(name in deps)) throw new Error(name); return deps[name]; });
  return { get: table => loadedModule.exports.GET({ nextUrl: new URL(`https://example.test/api/export?table=${table}`) }), filters };
}

test('CSV export enforces session, role, and table scope', async () => {
  assert.equal((await route(null).get('fundings')).status, 401);
  for (const role of ['cashier', 'confirmer', 'platform_admin']) assert.equal((await route({ role, company_id: 'company-a' }).get('fundings')).status, 403);
  assert.equal((await route({ role: 'company_admin', company_id: 'company-a' }).get('invalid')).status, 400);
});

test('CSV export scopes every query to the admin company and escapes spreadsheet formulas', async () => {
  const fixture = route({ role: 'company_admin', company_id: 'company-a' }, [{ id: 'row', company_id: 'company-a', business_date: '2026-12-19', amount: '12.00', reference: '=1+1', notes: 'a "quote"' }]);
  const response = await fixture.get('fundings');
  assert.equal(response.status, 200);
  assert.match(response.body, /"'=1\+1"/);
  assert.match(response.body, /"a ""quote"""/);
  assert.equal(response.headers['Cache-Control'], 'private, no-store');
  assert.ok(fixture.filters.length > 0);
  assert.ok(fixture.filters.every(([, column, value]) => (column === 'company_id' || column === 'id') && value === 'company-a'));
});
