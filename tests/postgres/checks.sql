set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$ declare v text; begin
  select available into v from public.admin_confirmer_balances('2026-12-21') where confirmer_id='00000000-0000-4000-8000-000000000002' and balance_type_id='00000000-0000-4000-8000-000000000005';
  if v <> '6.00' then raise exception 'admin selected-date balance is wrong'; end if;
  begin
    insert into public.fundings(company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000005','2026-12-21',0,'00000000-0000-4000-8000-000000000001');
    raise exception 'zero funding unexpectedly accepted';
  exception when check_violation then null; end;
  begin
    insert into public.fundings(company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000005','2026-12-21',-1,'00000000-0000-4000-8000-000000000001');
    raise exception 'negative funding unexpectedly accepted';
  exception when check_violation then null; end;
end $$;
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
do $$ declare l record; first_id uuid; retry_id uuid; begin
  select * into l from public.confirmer_allocation_limits('2026-12-21') where balance_type_id='00000000-0000-4000-8000-000000000005';
  if l.on_date <> '6.00' or l.current_available <> '9.00' or l.safe_available <> '6.00' then raise exception 'incorrect dated limits: %',row_to_json(l); end if;
  begin
    perform public.record_assigned_allocation_v2('00000000-0000-4000-8000-000000000011',(select id from public.test_refs where name='assignment1'),'2026-12-21',null,'00000000-0000-4000-8000-000000000005',7,'','');
    raise exception 'overdraw unexpectedly accepted';
  exception when raise_exception then if sqlerrm <> 'Insufficient available balance for this business date' then raise; end if; end;
  first_id := public.record_assigned_allocation_v2('00000000-0000-4000-8000-000000000012',(select id from public.test_refs where name='assignment1'),'2026-12-21',null,'00000000-0000-4000-8000-000000000005',5,'','');
  retry_id := public.record_assigned_allocation_v2('00000000-0000-4000-8000-000000000012',(select id from public.test_refs where name='assignment1'),'2026-12-21',null,'00000000-0000-4000-8000-000000000005',5,'','');
  if first_id <> retry_id then raise exception 'retry returned a different allocation'; end if;
  begin
    perform public.record_assigned_allocation_v2('00000000-0000-4000-8000-000000000012',(select id from public.test_refs where name='assignment1'),'2026-12-21',null,'00000000-0000-4000-8000-000000000005',4,'','');
    raise exception 'changed retry unexpectedly accepted';
  exception when raise_exception then if sqlerrm <> 'This submission was already used with different details' then raise; end if; end;
end $$;
reset role;
