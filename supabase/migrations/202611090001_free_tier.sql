begin;
-- Permanent free access. Existing Stripe records and historical usage are retained.
insert into public.billing_plan_catalog values ('free',0,50,25,250,2,1,1,1,0,1,7)
on conflict(id) do update set price_cents=excluded.price_cents,chat_messages=excluded.chat_messages,
 workflow_runs=excluded.workflow_runs,work_credits=excluded.work_credits,employees=excluded.employees,
 applications=excluded.applications,scheduled_workflows=excluded.scheduled_workflows,
 concurrent_jobs=excluded.concurrent_jobs,triggers=excluded.triggers,members=excluded.members,history_days=excluded.history_days;
alter table public.subscriptions drop constraint subscriptions_plan_id_check;
alter table public.subscriptions add constraint subscriptions_plan_id_check check(plan_id in ('free','trial','starter','pro','business'));
create or replace function public.ai_start_workspace_trial() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.subscriptions(organization_id,status,plan_id,period_start,period_end)
 values(new.id,'free','free',date_trunc('month',now() at time zone 'UTC') at time zone 'UTC',
  (date_trunc('month',now() at time zone 'UTC')+interval '1 month') at time zone 'UTC')
 on conflict(organization_id) do nothing;
 return new;
end $$;
create or replace function public.ai_current_plan(p_org uuid) returns public.billing_plan_catalog language plpgsql security definer set search_path='' as $$
declare s public.subscriptions;p public.billing_plan_catalog;
begin
 if not exists(select 1 from public.organizations where id=p_org) then raise exception 'Workspace access denied'; end if;
 select * into s from public.subscriptions where organization_id=p_org;
 if s.status='active' and s.period_end>now() and s.plan_id in ('starter','pro','business') then
  select * into p from public.billing_plan_catalog where id=s.plan_id;
 end if;
 if p.id is null then select * into p from public.billing_plan_catalog where id='free'; end if;
 return p;
end $$;
create function public.ai_billing_period_start(p_org uuid) returns date language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog;period date;
begin
 p:=public.ai_current_plan(p_org);
 if p.id='free' then return date_trunc('month',now() at time zone 'UTC')::date; end if;
 select (period_start at time zone 'UTC')::date into period from public.subscriptions where organization_id=p_org;
 return coalesce(period,date_trunc('month',now() at time zone 'UTC')::date);
end $$;
update public.subscriptions set status='free',plan_id='free',
 period_start=date_trunc('month',now() at time zone 'UTC') at time zone 'UTC',
 period_end=(date_trunc('month',now() at time zone 'UTC')+interval '1 month') at time zone 'UTC'
where stripe_subscription_id is null and status in ('inactive','trialing','trial_ineligible','free');
create or replace function public.ai_meter_scheduled_job() returns trigger language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog;s public.subscriptions;period date;r uuid;
begin
 if new.parent_id is null and new.status<>'queued' then return new; end if;
 p:=public.ai_current_plan(new.organization_id);
 select * into s from public.subscriptions where organization_id=new.organization_id;
 period:=public.ai_billing_period_start(new.organization_id);
 r:=public.ai_reserve_allowance(new.organization_id,new.user_id,'workflow_runs','job:'||new.id::text,1,p.workflow_runs,period,'2026-11-08-v2');
 perform public.ai_settle_allowance(r,1);
 return new;
end $$;

create or replace function public.ai_reserve_app_slot(p_org uuid,p_slug text,p_connected text[]) returns void language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog; n bigint;
begin
 perform 1 from public.organizations where id=p_org for update;
 p:=public.ai_current_plan(p_org);
 delete from public.billing_app_slots where organization_id=p_org and created_at<now()-interval '15 minutes'
  and not (slug=any(coalesce(p_connected,array[]::text[])));
 if length(p_slug) not between 1 and 100 then raise exception 'Invalid application'; end if;
 insert into public.billing_app_slots(organization_id,slug) select p_org,unnest(p_connected) on conflict do nothing;
 if exists(select 1 from public.billing_app_slots where organization_id=p_org and slug=p_slug) then return; end if;
 select count(*) into n from public.billing_app_slots where organization_id=p_org;
 if p.applications is not null and n>=p.applications then raise exception 'Connected application limit reached. Disconnect an app or upgrade in Billing & usage.'; end if;
 insert into public.billing_app_slots values(p_org,p_slug,now());
end $$;

-- Resource reservations are shared across the durable and legacy runners.
alter table public.billing_legacy_resources drop constraint billing_legacy_resources_kind_check;
alter table public.billing_legacy_resources add constraint billing_legacy_resources_kind_check check(kind in ('scheduled_workflows','triggers','active_workflows'));
create or replace function public.ai_set_legacy_resource(p_org uuid,p_key text,p_kind text,p_active boolean) returns void language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog;n bigint;lim bigint;
begin
 perform 1 from public.organizations where id=p_org for update;
 if p_kind not in ('scheduled_workflows','triggers','active_workflows') then raise exception 'Invalid resource kind'; end if;
 if p_active then
  p:=public.ai_current_plan(p_org);
  lim:=case when p_kind='active_workflows' then case when p.id='free' then 1 else 2147483647 end when p_kind='scheduled_workflows' then p.scheduled_workflows else p.triggers end;
  select count(*) into n from public.billing_legacy_resources where organization_id=p_org and kind=p_kind and active and resource_key<>p_key;
  n:=n+(select count(*) from public.ai_jobs where organization_id=p_org and status not in ('paused','cancelled') and case when p_kind='active_workflows' then parent_id is null and (schedule is not null or event_instance is not null) when p_kind='scheduled_workflows' then schedule is not null else event_instance is not null end);
  if n>=lim then raise exception 'Active resource limit reached. Pause another resource or upgrade in Billing & usage.'; end if;
 end if;
 insert into public.billing_legacy_resources values(p_org,p_key,p_kind,p_active,now()) on conflict(organization_id,resource_key,kind) do update set active=p_active;
end $$;

create function public.ai_assert_plan_schedule(p_org uuid,p_schedule jsonb) returns void language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog;
begin
 p:=public.ai_current_plan(p_org);
 if p.id='free' and p_schedule is not null and (
   coalesce(p_schedule->>'kind','') not in ('daily','weekly','monthly','interval') or
   (p_schedule->>'kind'='interval' and coalesce((p_schedule->>'minutes')::integer,0)<1440)
 ) then raise exception 'Free includes daily scheduling. Choose daily or a slower schedule, or upgrade.'; end if;
end $$;
create function public.ai_set_workflow_resources(p_org uuid,p_key text,p_kind text,p_active boolean,p_schedule jsonb default null) returns void language plpgsql security definer set search_path='' as $$
begin
 if p_kind not in ('manual','scheduled','event') then raise exception 'Invalid workflow trigger'; end if;
 if p_active then perform public.ai_assert_plan_schedule(p_org,p_schedule); end if;
 perform public.ai_set_legacy_resource(p_org,p_key,'active_workflows',p_active);
 if p_kind<>'manual' then
  perform public.ai_set_legacy_resource(p_org,p_key,case when p_kind='scheduled' then 'scheduled_workflows' else 'triggers' end,p_active);
 end if;
end $$;
-- Existing excess employees remain saved after a downgrade; execution uses eligible seats.
create function public.ai_assert_employee_access(p_org uuid,p_employee uuid) returns void language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog;
begin
 p:=public.ai_current_plan(p_org);
 if not exists(select 1 from (select id from public.agents where organization_id=p_org and deleted_at is null and status='active'
   order by case when template='Supervisor' then 0 else 1 end,created_at,id limit p.employees) eligible where id=p_employee)
 then raise exception 'AI employee execution limit reached. Pause another employee or upgrade in Billing & usage.'; end if;
end $$;
create function public.ai_free_job_capacity() returns trigger language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog;n bigint;
begin
 perform 1 from public.organizations where id=new.organization_id for update;
 p:=public.ai_current_plan(new.organization_id);
 perform public.ai_assert_employee_access(new.organization_id,new.employee_id);
 if p.id<>'free' then return new; end if;
 perform public.ai_assert_plan_schedule(new.organization_id,new.schedule);
 if new.event_instance is not null then raise exception 'App event triggers require a paid plan. Free includes daily scheduling.'; end if;
 if new.parent_id is null and new.schedule is not null then
  select count(*) into n from public.ai_jobs where organization_id=new.organization_id and id<>new.id and parent_id is null
   and (schedule is not null or event_instance is not null) and status not in ('paused','cancelled');
  n:=n+(select count(*) from public.billing_legacy_resources where organization_id=new.organization_id and kind='active_workflows' and active);
  if n>=1 then raise exception 'Free includes 1 active workflow. Pause another workflow or upgrade in Billing & usage.'; end if;
 end if;
 return new;
end $$;
create trigger billing_free_job_capacity before insert or update of status,schedule,event_instance on public.ai_jobs
 for each row when(new.status in ('queued','running','watching')) execute function public.ai_free_job_capacity();
create or replace function public.ai_activity_cutoff(p_org uuid) returns timestamptz language plpgsql stable security definer set search_path='' as $$
declare p public.billing_plan_catalog;
begin
 if not public.is_org_member(p_org) then return null; end if;
 p:=public.ai_current_plan(p_org);
 return now()-make_interval(days=>p.history_days);
end $$;
revoke all on function public.ai_billing_period_start(uuid),public.ai_assert_plan_schedule(uuid,jsonb),
 public.ai_set_workflow_resources(uuid,text,text,boolean,jsonb),public.ai_assert_employee_access(uuid,uuid),public.ai_free_job_capacity() from public,anon,authenticated;
grant execute on function public.ai_billing_period_start(uuid),public.ai_assert_plan_schedule(uuid,jsonb),
 public.ai_set_workflow_resources(uuid,text,text,boolean,jsonb),public.ai_assert_employee_access(uuid,uuid) to service_role;
commit;
