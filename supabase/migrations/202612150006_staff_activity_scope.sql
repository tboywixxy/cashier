-- Staff history contains financial activity they performed or that affects them.
-- Administrative team and company events stay in the company admin's history.
drop policy audit_read on public.audit_events;
create policy audit_read on public.audit_events for select to authenticated using (
  (company_id = public.app_company_id() and (
    public.app_role() = 'company_admin'
    or (
      public.app_role() in ('cashier', 'confirmer')
      and (actor_id = auth.uid() or affected_actor_id = auth.uid())
      and action in (
        'funding.created', 'receipt.created', 'allocation.created',
        'allocation.acknowledged', 'report.submitted', 'report.line.recorded',
        'balance.opening.recorded', 'balance.closing.recorded', 'record.corrected'
      )
    )
  ))
  or (company_id is null and public.app_role() = 'platform_admin')
);
