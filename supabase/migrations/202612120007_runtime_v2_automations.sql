begin;
alter table public.rt_runs add column automation_paused boolean not null default false,add column automation_hidden boolean not null default false;
create table public.rt_automation_flags(org_id uuid primary key references public.organizations(id),enabled boolean not null default false,limits jsonb not null);
alter table public.rt_workflows add column owner_id uuid,add column agent_id uuid,add column lifecycle text not null default 'draft' check(lifecycle in ('draft','active','paused','archived','needs_review')),add column current_version uuid,add column pending_version uuid,add column source_key text,
  add foreign key(org_id,owner_id) references public.organization_members(organization_id,user_id),
  add foreign key(org_id,agent_id) references public.agents(organization_id,id),add unique(org_id,owner_id,source_key);
alter table public.rt_workflow_versions add unique(org_id,workflow_id,id);
alter table public.rt_workflows add foreign key(org_id,id,pending_version) references public.rt_workflow_versions(org_id,workflow_id,id),add foreign key(org_id,id,current_version) references public.rt_workflow_versions(org_id,workflow_id,id);
create table public.rt_workflow_reviews(org_id uuid not null,version_id uuid not null,reviewer uuid not null,spec_hash text not null,created_at timestamptz not null default now(),primary key(org_id,version_id),
 foreign key(org_id,version_id) references public.rt_workflow_versions(org_id,id),foreign key(org_id,reviewer) references public.organization_members(organization_id,user_id));
create table public.rt_recurring_approvals(org_id uuid not null,version_id uuid not null,node_id text not null,action_hash text not null,reviewer uuid not null,expires_at timestamptz not null,
 primary key(org_id,version_id,node_id,expires_at),foreign key(org_id,version_id) references public.rt_workflow_reviews(org_id,version_id),foreign key(org_id,reviewer) references public.organization_members(organization_id,user_id));
alter table public.rt_triggers add unique(org_id,workflow_version_id);
create unique index rt_provider_instance on public.rt_triggers(composio_trigger_id) where composio_trigger_id is not null;
create unique index rt_registered_source on public.rt_triggers((config->>'account'),(config->>'eventType')) where composio_trigger_id is not null;
alter table public.rt_trigger_events add column workflow_id uuid,add foreign key(org_id,workflow_id) references public.rt_workflows(org_id,id),add unique(org_id,workflow_id,fire_key),add column run_id uuid,add column payload jsonb,add foreign key(org_id,run_id) references public.rt_runs(org_id,id);
create table public.rt_automation_imports(org_id uuid not null,owner_id uuid not null,source text not null,source_key text not null,digest text not null,details jsonb not null,created_at timestamptz not null default now(),primary key(org_id,owner_id,source,source_key),foreign key(org_id,owner_id) references public.organization_members(organization_id,user_id));
do $$ declare t text; begin
 foreach t in array array['rt_automation_flags','rt_workflow_reviews','rt_recurring_approvals','rt_automation_imports'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
 execute format('grant select on public.%I to rt_worker',t);
 execute format('create policy rt_member on public.%I to rt_worker using(public.is_org_member(org_id)) with check(public.is_org_member(org_id))',t);
 end loop; end $$;
grant select on public.rt_automation_flags to authenticated;
create policy rt_flag_visible on public.rt_automation_flags for select to authenticated using(public.is_org_member(org_id));
grant insert on public.rt_recurring_approvals,public.rt_automation_imports,public.rt_workflow_reviews to rt_worker;
create policy rt_recurring_owner on public.rt_recurring_approvals as restrictive to rt_worker using(reviewer=public.rt_subject(org_id));
create trigger rt_immutable before update or delete on public.rt_recurring_approvals for each row execute function public.rt_reject_mutation();
-- Materialize the owner's exact authorization only when admission creates a step for its pinned version.
create function public.rt_apply_recurring_approval() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 insert into public.rt_approvals(org_id,run_id,node_id,action_hash,requested_for,decided_by,status,expires_at)
 select r.org_id,r.id,new.node_id,g.action_hash,g.reviewer,g.reviewer,'approved',g.expires_at from public.rt_runs r
 join public.rt_recurring_approvals g on (g.org_id,g.version_id)=(r.org_id,r.workflow_version_id)
 join public.rt_workflows w on (w.org_id,w.current_version)=(g.org_id,g.version_id)
 where (r.org_id,r.id)=(new.org_id,new.run_id) and g.node_id=new.node_id and g.reviewer=r.user_id and w.lifecycle='active'
 and g.reviewer=public.rt_subject(r.org_id) and g.expires_at>clock_timestamp() order by g.expires_at desc limit 1;
 return new;
end $$;
create trigger rt_recurring_step after insert on public.rt_steps for each row when(new.kind='call') execute function public.rt_apply_recurring_approval();
create policy rt_import_owner on public.rt_automation_imports as restrictive to rt_worker using(owner_id=public.rt_subject(org_id));
create policy rt_review_owner on public.rt_workflow_reviews as restrictive to rt_worker using(reviewer=public.rt_subject(org_id));
create trigger rt_immutable before update or delete on public.rt_workflow_reviews for each row execute function public.rt_reject_mutation();
create trigger rt_immutable before update or delete on public.rt_automation_imports for each row execute function public.rt_reject_mutation();
create policy rt_workflow_owner on public.rt_workflows as restrictive for all to authenticated,rt_worker using(owner_id is null or owner_id=public.rt_subject(org_id));
create policy rt_version_owner on public.rt_workflow_versions as restrictive for all to authenticated,rt_worker using(exists(select 1 from public.rt_workflows w where (w.org_id,w.id)=(rt_workflow_versions.org_id,workflow_id)));
create policy rt_trigger_owner on public.rt_triggers as restrictive for all to authenticated,rt_worker using(exists(select 1 from public.rt_workflow_versions v where (v.org_id,v.id)=(rt_triggers.org_id,workflow_version_id)));
create policy rt_fire_owner on public.rt_trigger_events as restrictive for all to authenticated,rt_worker using(exists(select 1 from public.rt_triggers t where (t.org_id,t.id)=(rt_trigger_events.org_id,trigger_id)));
-- The worker enumerates identities only. Actual row locks, reads and dispatches use member-scoped connections.
create function public.rt_automation_jobs() returns table(org_id uuid,user_id uuid,id uuid,kind text) language sql security definer set search_path='' as $$
 select j.org_id,j.owner_id,j.id,j.kind from (
 select w.org_id,w.owner_id,t.id,'schedule'::text kind,t.next_fire_at due from public.rt_workflows w join public.rt_triggers t on (t.org_id,t.workflow_version_id)=(w.org_id,w.current_version)
 where w.lifecycle='active' and t.next_fire_at<=clock_timestamp()
 union all select r.org_id,r.user_id,r.id,'run',r.created_at from public.rt_runs r where r.workflow_version_id is not null and (r.status='queued' or (r.status='running' and r.lease_until<=clock_timestamp()))
 ) j join lateral (select 1 from public.rt_automation_flags f where f.org_id=j.org_id and f.enabled) f on true
 order by row_number() over(partition by j.kind,j.org_id order by due,j.id),due,j.id limit 128
$$;
create function public.rt_automation_event_owner(instance text) returns table(org_id uuid,user_id uuid,id uuid) language sql security definer set search_path='' as $$
 select w.org_id,w.owner_id,t.id from public.rt_triggers t join public.rt_workflow_versions v on (v.org_id,v.id)=(t.org_id,t.workflow_version_id) join public.rt_workflows w on (w.org_id,w.id)=(v.org_id,v.workflow_id)
 where t.composio_trigger_id=instance
$$;
revoke all on function public.rt_automation_jobs(),public.rt_automation_event_owner(text) from public,anon,authenticated;
grant execute on function public.rt_automation_jobs(),public.rt_automation_event_owner(text) to service_role;
create function public.rt_automation_capacity(o uuid,w uuid,active boolean) returns void language plpgsql security definer set search_path='' as $$
declare config jsonb; begin
 select v.spec->'trigger' into strict config from public.rt_workflows f join public.rt_workflow_versions v on (v.org_id,v.id)=(f.org_id,f.current_version) where f.org_id=o and f.id=w and f.owner_id=public.rt_subject(o);
 perform public.ai_set_workflow_resources(o,w::text,case config->>'kind' when 'schedule' then 'scheduled' else config->>'kind' end,active,config->'schedule');
end $$;
revoke all on function public.rt_automation_capacity(uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.rt_automation_capacity(uuid,uuid,boolean) to rt_worker;
-- Charge the existing workflow allowance once in the same transaction as the new occurrence.
create function public.rt_automation_allowance(o uuid,r uuid,policy text,definition jsonb) returns boolean language plpgsql security definer set search_path='' as $$
declare uid uuid; reservation uuid; begin
 select user_id into strict uid from public.rt_runs where org_id=o and id=r and workflow_version_id is not null and user_id=public.rt_subject(o);
 insert into public.billing_credit_policies(id,definition) values(policy,definition) on conflict(id) do nothing;
 reservation:=public.ai_reserve_allowance(o,uid,'workflow_runs','rt-automation/'||r,1,(public.ai_current_plan(o)).workflow_runs::bigint,public.rt_period(o),policy,false);
 perform public.ai_settle_allowance(reservation,1);
 return true;
exception when raise_exception then
 if sqlerrm like '%USAGE_LIMIT_REACHED%' then return false; end if; raise;
end $$;
revoke all on function public.rt_automation_allowance(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rt_automation_allowance(uuid,uuid,text,jsonb) to rt_worker;
commit;
