insert into auth.users(id) values ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002'),('00000000-0000-4000-8000-000000000003');
insert into public.companies(id,name,contact_email,subscription_status,subscription_starts_on,subscription_ends_on) values ('00000000-0000-4000-8000-000000000004','Isolated company','qa@example.test','active','2020-01-01','2099-01-01');
insert into public.profiles(id,company_id,full_name,email,role) values
('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000004','Admin','admin@example.test','company_admin'),
('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000004','Confirmer','confirmer@example.test','confirmer'),
('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004','Cashier','cashier@example.test','cashier');
insert into public.balance_types(id,company_id,name) values
('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000004','Dated'),
('00000000-0000-4000-8000-000000000006','00000000-0000-4000-8000-000000000004','Concurrent');
create table public.test_refs(name text primary key,id uuid not null); grant select,insert on public.test_refs to authenticated;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
insert into public.test_refs select 'device1',public.add_device('Isolated device 1');
insert into public.test_refs select 'device2',public.add_device('Isolated device 2');
insert into public.test_refs select 'assignment1',public.set_device_shift_assignment(id,'00000000-0000-4000-8000-000000000003','morning') from public.test_refs where name='device1';
insert into public.test_refs select 'assignment2',public.set_device_shift_assignment(id,'00000000-0000-4000-8000-000000000003','morning') from public.test_refs where name='device2';
insert into public.fundings(id,company_id,confirmer_id,balance_type_id,business_date,amount,created_by) values ('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000005','2026-12-22',3,'00000000-0000-4000-8000-000000000001');
select public.admin_set_confirmer_initial_balance('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000005',6);
select public.admin_set_confirmer_initial_balance('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000006',100);
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
select public.transfer_answer('funding','00000000-0000-4000-8000-000000000007',3,'confirmed','');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',false);
select public.ensure_assigned_device_shift(id,'2026-12-21') from public.test_refs where name in ('assignment1','assignment2');
reset role;
