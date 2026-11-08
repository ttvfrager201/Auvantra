begin;
create table public.billing_plan_catalog (
 id text primary key, price_cents integer not null, chat_messages integer not null, workflow_runs integer not null,work_credits integer not null,
 employees integer not null,applications integer,scheduled_workflows integer not null,concurrent_jobs integer not null,triggers integer not null,members integer not null,history_days integer not null
);
insert into public.billing_plan_catalog values
 ('trial',0,30,5,100,1,2,0,1,0,1,7),('starter',1900,300,50,1000,2,5,3,1,1,1,7),
 ('pro',3900,1200,200,3500,5,20,15,2,10,2,30),('business',9900,4000,750,12000,15,null,50,4,50,5,90);
alter table public.billing_plan_catalog enable row level security;
grant select on public.billing_plan_catalog to service_role;
create function public.ai_current_plan(p_org uuid) returns public.billing_plan_catalog language plpgsql security definer set search_path='' as $$
declare s public.subscriptions; p public.billing_plan_catalog;
begin
 select * into s from public.subscriptions where organization_id=p_org;
 if s.status='trialing' and s.trial_end>now() then select * into p from public.billing_plan_catalog where id='trial';
 elsif s.status='active' and s.period_end>now() then select * into p from public.billing_plan_catalog where id=s.plan_id;
 end if;
 if p.id is null then raise exception 'Your trial or subscription has ended. Upgrade in Billing & usage.'; end if;
 return p;
end $$;
-- Lock the workspace before checking capacity. Applies to owner RPCs and workers.
create function public.ai_resource_entitlement() returns trigger language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog; n bigint;
begin
 perform 1 from public.organizations where id=new.organization_id for update;
 if TG_TABLE_NAME='agents' then
  if new.deleted_at is not null or new.status<>'active' then return new; end if;
  if TG_OP='UPDATE' and old.status='active' and old.deleted_at is null then return new; end if;
  -- Alex is seeded during organization creation, before its trial subscription exists.
  if TG_OP='INSERT' and new.template='Supervisor' and not exists(select 1 from public.agents where organization_id=new.organization_id) then return new; end if;
  p:=public.ai_current_plan(new.organization_id);
  select count(*) into n from public.agents where organization_id=new.organization_id and deleted_at is null and status='active' and id<>new.id;
  if n>=p.employees then raise exception 'AI employee limit reached. Upgrade in Billing & usage.'; end if;
 elsif TG_TABLE_NAME='organization_members' then
  if new.role='owner' then return new; end if;
  p:=public.ai_current_plan(new.organization_id);
  select count(*) into n from public.organization_members where organization_id=new.organization_id and user_id<>new.user_id;
  if n>=p.members then raise exception 'Workspace member limit reached'; end if;
 elsif TG_TABLE_NAME='ai_jobs' then
  p:=public.ai_current_plan(new.organization_id);
  if p.id='trial' and new.mode='autopilot' then raise exception 'Trial requires review-first execution'; end if;
  if new.status='running' then
   select count(*) into n from public.ai_jobs where organization_id=new.organization_id and status='running' and id<>new.id;
   n:=n+(select count(*) from public.billing_execution_leases where organization_id=new.organization_id and expires_at>now());
   if n>=p.concurrent_jobs then raise exception 'Concurrent job limit reached'; end if;
  end if;
  if new.schedule is not null and new.status not in ('paused','cancelled') then
   select count(*) into n from public.ai_jobs where organization_id=new.organization_id and schedule is not null and status not in ('paused','cancelled') and id<>new.id;
   n:=n+(select count(*) from public.billing_legacy_resources where organization_id=new.organization_id and kind='scheduled_workflows' and active);
   if n>=p.scheduled_workflows then raise exception 'Scheduled workflow limit reached'; end if;
  end if;
  if new.event_instance is not null and new.status not in ('paused','cancelled') then
   select count(*) into n from public.ai_jobs where organization_id=new.organization_id and event_instance is not null and status not in ('paused','cancelled') and id<>new.id;
   n:=n+(select count(*) from public.billing_legacy_resources where organization_id=new.organization_id and kind='triggers' and active);
   if n>=p.triggers then raise exception 'App trigger limit reached'; end if;
  end if;
 end if;
 return new;
end $$;
create trigger billing_agent_capacity before insert or update of status,deleted_at on public.agents for each row execute function public.ai_resource_entitlement();
create trigger billing_member_capacity before insert on public.organization_members for each row execute function public.ai_resource_entitlement();
create trigger billing_job_capacity before insert or update of status,schedule,event_instance on public.ai_jobs for each row when (new.status in ('queued','running','watching')) execute function public.ai_resource_entitlement();
-- Existing owner RPC retains its validations; replace obsolete demo capacity with paid capacity.
create or replace function public.create_agent(p_organization_id uuid,p_name text,p_template text,p_instructions text,p_status text default 'active',p_tool_limit integer default 4)
returns public.agents language plpgsql security definer set search_path='' as $$
declare result public.agents;
begin
 perform 1 from public.organizations where id=p_organization_id and owner_id=auth.uid() for update;
 if not found then raise exception 'Owner authorization required' using errcode='42501'; end if;
 perform public.ai_current_plan(p_organization_id);
 insert into public.agents(organization_id,name,template,instructions,status,tool_limit)
 values(p_organization_id,btrim(p_name),p_template,p_instructions,p_status,p_tool_limit) returning * into result;
 return result;
end $$;
create or replace function public.set_demo_plan(p_organization_id uuid,p_plan text) returns void language plpgsql security definer set search_path='' as $$
begin raise exception 'Subscription changes require Stripe Checkout or the Billing Portal'; end $$;
revoke all on function public.ai_current_plan(uuid),public.ai_resource_entitlement() from public,anon,authenticated;
grant execute on function public.ai_current_plan(uuid) to service_role;
commit;
