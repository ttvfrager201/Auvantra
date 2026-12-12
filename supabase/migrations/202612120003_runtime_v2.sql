begin;

-- Login credentials and membership in this role are provisioned by the operator.
-- Worker sessions bind the initiating member's JWT subject before using the store.
create role rt_worker nologin;
grant usage on schema public to rt_worker;
grant execute on function public.is_org_member(uuid), public.ai_current_plan(uuid) to rt_worker;

-- The legacy conversation table has a single-column primary key.
create unique index rt_conversation_org_id on public.chat_conversations (organization_id, id);
create unique index rt_message_conversation_id on public.chat_messages (conversation_id, id);

create table public.rt_workflows (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  name text not null,
  created_at timestamptz not null default now(),
  unique (org_id, id)
);

create table public.rt_workflow_versions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  workflow_id uuid not null,
  version integer not null check (version > 0),
  spec jsonb not null,
  spec_hash text not null,
  source_prompt text,
  scopes jsonb not null default '[]',
  limits jsonb not null default '{}',
  estimated_cost_micros bigint check (estimated_cost_micros >= 0),
  approved_by uuid,
  created_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, workflow_id) references public.rt_workflows(org_id, id),
  foreign key (org_id, approved_by) references public.organization_members(organization_id, user_id),
  unique (workflow_id, version)
);

create table public.rt_triggers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  workflow_version_id uuid not null,
  kind text not null check (kind in ('schedule', 'event')),
  config jsonb not null,
  timezone text,
  next_fire_at timestamptz,
  composio_trigger_id text,
  unique (org_id, id),
  foreign key (org_id, workflow_version_id) references public.rt_workflow_versions(org_id, id)
);

create table public.rt_trigger_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  trigger_id uuid not null,
  fire_key text not null,
  created_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, trigger_id) references public.rt_triggers(org_id, id),
  unique (trigger_id, fire_key)
);

create table public.rt_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  user_id uuid,
  agent_id uuid,
  kind text not null check (kind in ('interactive', 'task', 'scheduled', 'event')),
  conversation_id uuid,
  workflow_version_id uuid,
  trigger_id uuid,
  objective text,
  tier text check (tier in ('T0','T1','T2','T3')),
  status text not null default 'queued' check (status in ('queued','running','waiting_reconnection','blocked','completed','partial','failed','cancelled')),
  plan jsonb,
  plan_hash text,
  budget jsonb,
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  lease_owner text,
  lease_until timestamptz,
  heartbeat_at timestamptz,
  attempt integer not null default 0,
  request_key text not null check (length(request_key) > 0),
  created_at timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, request_key),
  check ((status = 'running') = (lease_owner is not null)),
  check ((lease_owner is null) = (lease_until is null)),
  foreign key (org_id, user_id) references public.organization_members(organization_id, user_id),
  foreign key (org_id, agent_id) references public.agents(organization_id, id),
  foreign key (org_id, conversation_id) references public.chat_conversations(organization_id, id),
  foreign key (org_id, workflow_version_id) references public.rt_workflow_versions(org_id, id),
  foreign key (org_id, trigger_id) references public.rt_triggers(org_id, id)
);

create table public.rt_artifacts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  run_id uuid not null,
  bytes bigint not null check (bytes >= 0),
  content jsonb not null,
  hash text not null,
  expires_at timestamptz,
  unique (org_id, id),
  foreign key (org_id, run_id) references public.rt_runs(org_id, id)
);

create table public.rt_steps (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  run_id uuid not null,
  node_id text not null,
  kind text not null,
  depends_on text[] not null default '{}',
  status text not null default 'pending' check (status in ('pending','running','succeeded','failed','blocked')),
  input jsonb,
  output_ref uuid,
  criteria jsonb,
  attempts integer not null default 0,
  started_at timestamptz,
  finished_at timestamptz,
  unique (org_id, id),
  foreign key (org_id, run_id) references public.rt_runs(org_id, id),
  foreign key (org_id, output_ref) references public.rt_artifacts(org_id, id),
  unique (run_id, node_id),
  unique (org_id, run_id, node_id)
);

create table public.rt_effects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  run_id uuid not null,
  node_id text not null,
  item_key text,
  toolkit text not null,
  tool text not null,
  tool_version text not null,
  effect text not null check (effect in ('read','write')),
  args_hash text not null,
  idempotency_key text not null,
  status text not null default 'planned' check (status in ('planned','dispatched','succeeded','failed','unknown','not_applied')),
  attempt integer not null default 0,
  error_class text check (error_class in ('retryable','auth_expired','validation','permission','permanent')),
  unique (org_id, id),
  foreign key (org_id, run_id, node_id) references public.rt_steps(org_id, run_id, node_id),
  unique (org_id, idempotency_key)
);

create table public.rt_receipts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  effect_id uuid not null,
  payload_hash text not null,
  summary jsonb not null,
  artifact_id uuid,
  provider_ref text,
  created_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, effect_id) references public.rt_effects(org_id, id),
  foreign key (org_id, artifact_id) references public.rt_artifacts(org_id, id),
  unique (effect_id)
);

create table public.rt_events (
  id bigserial primary key,
  org_id uuid not null references public.organizations(id),
  run_id uuid not null,
  type text not null,
  data jsonb not null,
  created_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, run_id) references public.rt_runs(org_id, id)
);

create table public.rt_approvals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  run_id uuid not null,
  node_id text not null,
  action_hash text not null,
  status text not null default 'pending',
  requested_for uuid not null,
  decided_by uuid,
  expires_at timestamptz not null,
  unique (org_id, id),
  foreign key (org_id, run_id, node_id) references public.rt_steps(org_id, run_id, node_id),
  foreign key (org_id, requested_for) references public.organization_members(organization_id, user_id),
  foreign key (org_id, decided_by) references public.organization_members(organization_id, user_id)
);

create table public.rt_tool_catalog (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  toolkit text not null,
  tool text not null,
  version text not null,
  schema jsonb not null,
  effect_hints jsonb not null,
  description text not null,
  tsv tsvector generated always as (to_tsvector('simple', tool || ' ' || description)) stored,
  unique (org_id, id),
  unique (org_id, toolkit, tool, version)
);

create table public.rt_tool_policy (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  catalog_id uuid not null,
  reconcile_probe jsonb,
  rate_limits jsonb,
  retry_class text,
  unique (org_id, id),
  foreign key (org_id, catalog_id) references public.rt_tool_catalog(org_id, id),
  unique (org_id, catalog_id)
);

create table public.rt_conversation_summaries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  conversation_id uuid not null,
  covered_message_id uuid not null,
  summary jsonb not null,
  source_run uuid,
  created_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, conversation_id) references public.chat_conversations(organization_id, id),
  foreign key (org_id, source_run) references public.rt_runs(org_id, id),
  foreign key (conversation_id, covered_message_id) references public.chat_messages(conversation_id, id),
  unique (org_id, conversation_id, covered_message_id)
);

create table public.rt_memory_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  scope text not null check (scope in ('user','agent','workspace','workflow')),
  scope_id uuid not null,
  scope_user_id uuid generated always as (case when scope='user' then scope_id end) stored,
  scope_agent_id uuid generated always as (case when scope='agent' then scope_id end) stored,
  scope_workflow_id uuid generated always as (case when scope='workflow' then scope_id end) stored,
  text text not null,
  source_run uuid not null,
  confidence numeric check (confidence between 0 and 1),
  tsv tsvector generated always as (to_tsvector('simple', text)) stored,
  expires_at timestamptz,
  unique (org_id, id),
  foreign key (org_id, source_run) references public.rt_runs(org_id, id),
  check (scope <> 'workspace' or scope_id = org_id),
  foreign key (org_id, scope_user_id) references public.organization_members(organization_id, user_id),
  foreign key (org_id, scope_agent_id) references public.agents(organization_id, id),
  foreign key (org_id, scope_workflow_id) references public.rt_workflows(org_id, id)
);

create table public.rt_usage_ledger (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  run_id uuid not null,
  node_id text,
  kind text not null check (kind in ('model','tool')),
  model text,
  tier text,
  tokens bigint not null default 0 check (tokens >= 0),
  cached_tokens bigint not null default 0 check (cached_tokens between 0 and tokens),
  cost_micros bigint not null check (cost_micros >= 0),
  credits numeric not null check (credits >= 0),
  created_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, run_id) references public.rt_runs(org_id, id),
  foreign key (org_id, run_id, node_id) references public.rt_steps(org_id, run_id, node_id)
);

create table public.rt_routing_policy (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  version integer not null,
  policy jsonb not null,
  budgets jsonb not null,
  created_at timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, version)
);

create index rt_runs_claim on public.rt_runs(org_id, status, created_at, id);
create index rt_runs_active on public.rt_runs(org_id, lease_until) where status = 'running';
create index rt_effects_dispatched on public.rt_effects(org_id, run_id) where status = 'dispatched';
create index rt_events_cursor on public.rt_events(org_id, run_id, id);
create index rt_triggers_due on public.rt_triggers(next_fire_at) where next_fire_at is not null;
create index rt_catalog_search on public.rt_tool_catalog using gin(tsv);
create index rt_memory_search on public.rt_memory_items using gin(tsv);

create function public.rt_reject_mutation() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception '% is append-only', tg_table_name;
end;
$$;

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'rt_workflows', 'rt_workflow_versions', 'rt_triggers', 'rt_trigger_events',
    'rt_runs', 'rt_artifacts', 'rt_steps', 'rt_effects', 'rt_receipts',
    'rt_events', 'rt_approvals', 'rt_tool_catalog', 'rt_tool_policy', 'rt_conversation_summaries',
    'rt_memory_items', 'rt_usage_ledger', 'rt_routing_policy'
  ] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', tbl);
    execute format('grant select on public.%I to authenticated', tbl);
    execute format('grant select, insert, update on public.%I to rt_worker', tbl);
    execute format('create policy rt_member_read on public.%I for select to authenticated using (public.is_org_member(org_id))', tbl);
    execute format('create policy rt_worker_member on public.%I to rt_worker using (public.is_org_member(org_id)) with check (public.is_org_member(org_id))', tbl);
  end loop;
  foreach tbl in array array['rt_receipts','rt_events','rt_usage_ledger','rt_workflow_versions'] loop
    execute format('create trigger rt_append_only before update or delete on public.%I for each row execute function public.rt_reject_mutation()', tbl);
  end loop;
end;
$$;
revoke all on sequence public.rt_events_id_seq from public, anon, authenticated, service_role;
grant usage on sequence public.rt_events_id_seq to rt_worker;

-- Caller holds the run row lock. Reads may start a fresh attempt within the
-- original three-attempt budget. An interrupted write always needs review.
create function public.rt_recover_dispatches(p_org uuid, p_run uuid) returns void
language sql security invoker set search_path = '' as $$
  update public.rt_effects set status = 'unknown'
    where org_id = p_org and run_id = p_run and status = 'dispatched';
  update public.rt_effects set status = case when attempt < 3 then 'planned' else 'failed' end,
    error_class = 'retryable'
    where org_id = p_org and run_id = p_run and status = 'unknown' and effect = 'read';
  update public.rt_steps s set status = 'blocked'
    where s.org_id = p_org and s.run_id = p_run and exists (
      select 1 from public.rt_effects e where e.org_id = s.org_id and e.run_id = s.run_id
        and e.node_id = s.node_id and e.status = 'unknown'
    );
$$;

create function public.rt_claim_run(p_org uuid, p_worker text) returns setof public.rt_runs
language plpgsql security invoker set search_path = '' as $$
declare
  candidate public.rt_runs;
  cap integer;
begin
  if not public.is_org_member(p_org) then return; end if;
  if p_worker is null or length(p_worker) = 0 then raise exception 'Worker identity required'; end if;
  -- READ COMMITTED takes a fresh snapshot for the count after serialization.
  -- A contending poll returns immediately so it can try another organization.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Run claims require READ COMMITTED';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended(p_org::text, 2811)) then return; end if;
  cap := (public.ai_current_plan(p_org)).concurrent_jobs;
  if cap is null or (select count(*) from public.rt_runs
      where org_id = p_org and status = 'running' and lease_until > clock_timestamp()) >= cap then return; end if;

  select * into candidate from public.rt_runs
    where org_id = p_org and (status = 'queued' or (status = 'running' and lease_until <= clock_timestamp()))
    order by created_at, id limit 1 for update skip locked;
  if not found then return; end if;
  if candidate.status = 'running' then
    perform public.rt_recover_dispatches(p_org, candidate.id);
  end if;
  return query update public.rt_runs set status = 'running', lease_owner = p_worker,
    heartbeat_at = clock_timestamp(), lease_until = clock_timestamp() + interval '45 seconds', attempt = attempt + 1
    where org_id = p_org and id = candidate.id returning *;
end;
$$;
revoke all on function public.rt_claim_run(uuid,text), public.rt_recover_dispatches(uuid,uuid),
  public.rt_reject_mutation() from public, anon, authenticated, service_role;
grant execute on function public.rt_claim_run(uuid,text), public.rt_recover_dispatches(uuid,uuid) to rt_worker;
commit;
