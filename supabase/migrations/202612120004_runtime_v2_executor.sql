begin;
alter table public.rt_usage_ledger add column external_action boolean not null default false;
alter table public.rt_runs
  add column plan_started_at timestamptz,
  add column verification jsonb;
alter table public.rt_steps
  add column projection jsonb,
  add column criteria_failures jsonb not null default '[]',
  add column last_polled_attempt integer,
  add column partial boolean not null default false,
  add column waiting_reason text;
alter table public.rt_effects
  add column resource_key text,
  add column independent boolean not null default false;
alter table public.rt_tool_catalog
  add column output_schema jsonb not null default '{}',
  add column scope text not null default '',
  add column cost_micros integer not null default 0 check (cost_micros >= 0);
create index rt_effects_capacity on public.rt_effects(org_id, toolkit, resource_key)
  where status in ('dispatched','unknown');
create index rt_approvals_action on public.rt_approvals(org_id,run_id,node_id,action_hash);
create index rt_usage_run on public.rt_usage_ledger(org_id,run_id);

-- The worker role has access to runtime objects and the membership helper.
-- Expose only its own bound subject, without granting access to auth tables.
create function public.rt_subject(p_org uuid) returns uuid language sql stable security definer set search_path='' as $$
  select auth.uid() where public.is_org_member(p_org);
$$;
revoke all on function public.rt_subject(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rt_subject(uuid) to rt_worker;

create function public.rt_guard_plan() returns trigger language plpgsql set search_path='' as $$
begin
  if old.plan_started_at is not null and (new.plan,new.plan_hash,new.budget,new.plan_started_at)
    is distinct from (old.plan,old.plan_hash,old.budget,old.plan_started_at) then
    raise exception 'Admitted plan is immutable';
  end if;
  if new.plan_started_at is not null and new.status='completed' then
    if new.verification->>'planHash' is distinct from new.plan_hash
       or new.verification->'failures' is distinct from '[]'::jsonb
       or new.verification->>'status' is distinct from 'completed'
       or exists(select 1 from public.rt_steps where org_id=new.org_id and run_id=new.id and (status<>'succeeded' or partial))
       or exists(select 1 from public.rt_effects e where e.org_id=new.org_id and e.run_id=new.id and
          (e.status<>'succeeded' or not exists(select 1 from public.rt_receipts r where r.org_id=e.org_id and r.effect_id=e.id)))
    then raise exception 'Run needs successful verification'; end if;
  end if;
  return new;
end $$;
create trigger rt_guard_plan before update on public.rt_runs for each row execute function public.rt_guard_plan();

-- Phase 2 state and its event commit together. Events contain identities and
-- machine states only. Never copy a plan, argument, receipt or output into them.
create function public.rt_record_transition() returns trigger language plpgsql set search_path='' as $$
declare target uuid; state text; node text;
begin
  if tg_table_name='rt_runs' then
    if new.plan_started_at is null then return null; end if;
    target:=new.id; state:=new.status;
  elsif tg_table_name='rt_receipts' then
    select run_id,node_id into target,node from public.rt_effects where org_id=new.org_id and id=new.effect_id;
  else
    target:=new.run_id;
  end if;
  if not exists(select 1 from public.rt_runs where org_id=new.org_id and id=target and plan_started_at is not null) then return null; end if;
  if tg_table_name in ('rt_steps','rt_effects','rt_approvals') then node:=new.node_id; state:=new.status; end if;
  insert into public.rt_events(org_id,run_id,type,data) values(new.org_id,target,'runtime_transition',
    jsonb_strip_nulls(jsonb_build_object('table',tg_table_name,'id',new.id,'node',node,'state',state,'operation',tg_op)));
  return null;
end $$;
do $$
declare tbl text;
begin
  foreach tbl in array array['rt_runs','rt_steps','rt_effects','rt_receipts','rt_artifacts','rt_approvals','rt_usage_ledger'] loop
    execute format('create trigger rt_record_transition after insert or update on public.%I for each row execute function public.rt_record_transition()',tbl);
  end loop;
end $$;
revoke all on function public.rt_guard_plan(),public.rt_record_transition() from public,anon,authenticated;
commit;
