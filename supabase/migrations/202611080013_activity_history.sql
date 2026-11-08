begin;
create function public.ai_activity_cutoff(p_org uuid) returns timestamptz language sql stable security definer set search_path='' as $$
 select now()-make_interval(days=>coalesce((select p.history_days from public.subscriptions s join public.billing_plan_catalog p on p.id=coalesce(s.plan_id,'trial') where s.organization_id=p_org),7)) where public.is_org_member(p_org);
$$;
revoke all on function public.ai_activity_cutoff(uuid) from public,anon;
grant execute on function public.ai_activity_cutoff(uuid) to authenticated;
alter policy job_owner_read on public.ai_job_events using(user_id=auth.uid() and public.is_org_owner(organization_id) and created_at>=public.ai_activity_cutoff(organization_id));
alter policy tenant_read on public.audit_logs using(public.is_org_member(organization_id) and created_at>=public.ai_activity_cutoff(organization_id));
alter policy tenant_read on public.task_events using(public.is_org_member(organization_id) and timestamp>=public.ai_activity_cutoff(organization_id));
-- Execution checkpoints and saved job records are retained regardless of history allowance.
commit;
