import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

// SQL Editor candidate for a database whose schema predates 014. Migration 013
// is superseded by 016. This does not update Supabase migration history.
const files = [
  "202612180014_admin_balance_ledger.sql",
  "202612180015_reconciliation_exclusions.sql",
  "202612180016_guard_shift_review.sql",
  "202612180017_meaningful_shift_review.sql",
];

const preflight = `do $preflight$
declare item text;
begin
  -- Do not overwrite a partly installed or manually created deployment.
  for item in select p.proname from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in (
      'admin_confirmer_balances','guard_shift_pending_receipts',
      'set_reconciliation_exclusion','reconciliation_confirmer_balances',
      'shift_review_capability','shift_review_capability_v3',
      'shift_exclusion_status','review_device_shift_v2')
  loop raise exception 'Candidate collision: function public.% already exists',item; end loop;
  for item in select c.relname from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname in (
      'reconciliation_exclusion_events','reconciliation_exclusion_lookup',
      'reconciliation_exclusion_events_id_seq')
  loop raise exception 'Candidate collision: relation public.% already exists',item; end loop;
  if exists(select 1 from pg_catalog.pg_trigger t
    where t.tgrelid=pg_catalog.to_regclass('public.device_shifts')
      and t.tgname='guard_shift_pending_receipts' and not t.tgisinternal) then
    raise exception 'Candidate collision: guard_shift_pending_receipts trigger exists';
  end if;
  for item in select x.name from (values
      ('public.companies'),('public.profiles'),('public.balance_types'),
      ('public.receipts'),('public.fundings'),('public.allocations'),
      ('public.transfer_responses'),('public.acknowledgements'),('public.corrections'),
      ('public.confirmer_initial_balances'),('public.confirmer_initial_corrections'),
      ('public.device_shifts'),('public.device_shift_balances'),
      ('public.device_shift_reports'),('public.device_shift_report_lines'),
      ('public.device_report_corrections')) x(name)
    where pg_catalog.to_regclass(x.name) is null
  loop raise exception 'Candidate prerequisite missing: %',item; end loop;
  for item in select x.name from (values
      ('public.submit_device_shift(uuid,jsonb,text)'),
      ('public.review_device_shift(uuid,text)'),
      ('public.correct_device_report_line(uuid,numeric,text)'),
      ('public.reject_financial_mutation()'),('public.app_company_id()'),
      ('public.app_role()'),('public.app_entitled(uuid)'),
      ('public.device_audit(uuid,uuid,uuid,text,jsonb)'),('auth.uid()')) x(name)
    where pg_catalog.to_regprocedure(x.name) is null
  loop raise exception 'Candidate prerequisite missing: %',item; end loop;
  for item in select x.relation_name || '.' || x.column_name from (values
      ('public.device_shift_report_lines','balance_type_id'),
      ('public.device_shift_balances','expected_closing'),
      ('public.device_shift_balances','actual_closing'),
      ('public.device_shift_balances','closing_review_note'),
      ('public.device_shift_balances','closing_reviewed_at'),
      ('public.device_shift_balances','closing_reviewed_by')) x(relation_name,column_name)
    where not exists(select 1 from pg_catalog.pg_attribute a
      where a.attrelid=pg_catalog.to_regclass(x.relation_name) and a.attname=x.column_name
        and a.attnum>0 and not a.attisdropped)
  loop raise exception 'Candidate prerequisite missing: %',item; end loop;
end $preflight$;`;

function withoutTransaction(sql, file) {
  const lines = sql.replaceAll("\r\n", "\n").split("\n");
  const starts = lines.flatMap((line, i) => /^begin;\s*$/i.test(line) ? [i] : []);
  const commits = lines.flatMap((line, i) => /^commit;\s*$/i.test(line) ? [i] : []);
  if (starts.length !== 1 || commits.length !== 1 || starts[0] >= commits[0] ||
      lines.slice(commits[0] + 1).some(line => line.trim() !== "")) {
    throw new Error(`Unexpected outer transaction in ${file}; review manually`);
  }
  return lines.filter((_, i) => i !== starts[0] && i !== commits[0]).join("\n").trimEnd();
}

export async function buildCandidate() {
  const bodies = await Promise.all(files.map(async file => ({
    file,
    body: withoutTransaction(await readFile(new URL(`../supabase/migrations/${file}`, import.meta.url), "utf8"), file),
  })));
  return `-- CANDIDATE FOR REVIEW: production changes require owner approval.\n-- Generated from 014-017; no transfer is excluded by this script.\n-- This SQL does not register migrations in Supabase history.\n-- Catalog preflight cannot establish full schema compatibility or verify function bodies.\nbegin;\n\n${preflight}\n\n${bodies.map(({file, body}) => `-- BEGIN ${file}\n${body}\n-- END ${file}`).join("\n\n")}\n\ncommit;\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = new URL("../supabase/reconciliation_candidate.sql", import.meta.url);
  await writeFile(target, await buildCandidate(), "utf8");
  console.log(`Wrote ${fileURLToPath(target)}. Review before any deployment.`);
}
