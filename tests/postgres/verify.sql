do $$ begin
  if (select count(*) from public.allocations where reference in ('RACE-ONE','RACE-TWO')) <> 1 then raise exception 'competing allocation count is wrong'; end if;
  if (select count(*) from public.allocations where reference='RACE-RETRY') <> 1 then raise exception 'duplicate retry created more than one allocation'; end if;
  if public.confirmer_balance_for('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000006') <> 30 then raise exception 'final balance is wrong'; end if;
end $$;
