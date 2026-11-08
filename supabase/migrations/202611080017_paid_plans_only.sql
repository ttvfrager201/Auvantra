begin;
-- Free trials have been retired. Keep historical records, never create a grant
-- and never convert an introductory workspace into an automatic paid charge.
create or replace function public.ai_start_workspace_trial() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.subscriptions(organization_id,status) values(new.id,'inactive') on conflict(organization_id) do nothing;
 return new;
end $$;
create or replace function public.ai_current_plan(p_org uuid) returns public.billing_plan_catalog language plpgsql security definer set search_path='' as $$
declare s public.subscriptions;p public.billing_plan_catalog;
begin
 select * into s from public.subscriptions where organization_id=p_org;
 if s.status='active' and s.period_end>now() and s.plan_id in ('starter','pro','business') then
  select * into p from public.billing_plan_catalog where id=s.plan_id;
 end if;
 if p.id is null then raise exception 'Choose a subscription in Billing & usage to continue.'; end if;
 return p;
end $$;
update public.subscriptions set status='inactive',plan_id=null,period_end=now()
where status in ('trialing','trial_ineligible') and stripe_subscription_id is null;
create or replace function public.ai_job_claim() returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.ai_jobs;p public.billing_plan_catalog;
begin
 for j in select * from public.ai_jobs where status='running' and lease_until<now() for update skip locked loop
  if exists(select 1 from public.ai_job_steps s where s.job_id=j.id and s.position=j.cursor and s.status='dispatched' and (s.action->>'write')::boolean) then
   update public.ai_jobs set status='uncertain',error='The external action outcome is unknown. Inspect the provider before retrying.',lease_token=null,lease_until=null where id=j.id;
   perform public.ai_job_log(j,'uncertain','The external action outcome is unknown. It will not be retried automatically.');
  else
   begin
    perform public.ai_current_plan(j.organization_id);
    update public.ai_jobs set status='queued',lease_token=null,lease_until=null where id=j.id;
   exception when raise_exception then
    update public.ai_jobs set status='paused',error='Subscription review required. Existing checkpoints are preserved.',lease_token=null,lease_until=null where id=j.id;
   end;
  end if;
 end loop;
 for j in select * from public.ai_jobs where status='queued' and available_at<=now() order by available_at,created_at for update skip locked limit 1000 loop
  perform 1 from public.organizations where id=j.organization_id for update skip locked;
  if not found then continue; end if;
  begin p:=public.ai_current_plan(j.organization_id);
  exception when raise_exception then
   update public.ai_jobs set status='paused',error='Choose a subscription in Billing & usage to continue. Your work is saved.' where id=j.id;
   continue;
  end;
  if (select count(*) from public.ai_jobs where organization_id=j.organization_id and status='running')+(select count(*) from public.billing_execution_leases where organization_id=j.organization_id and expires_at>now())>=p.concurrent_jobs then continue; end if;
  update public.ai_jobs set status='running',lease_token=gen_random_uuid(),lease_until=now()+interval '3 minutes',updated_at=now() where id=j.id returning * into j;
  return to_jsonb(j);
 end loop;
 return null;
end $$;

commit;
