-- AgentOS foundation. Apply once to a new, empty Supabase project.
begin;
create extension if not exists pgcrypto;
create table public.organizations (
  id uuid primary key default gen_random_uuid(), name text not null check(length(name) between 2 and 100),
  owner_id uuid not null unique references auth.users(id), created_at timestamptz not null default now()
);
create table public.organization_members (
  organization_id uuid not null references public.organizations(id), user_id uuid not null references auth.users(id),
  role text not null check(role in ('owner','member')), primary key(organization_id,user_id)
);
create function public.is_org_member(org uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.organization_members where organization_id=org and user_id=auth.uid());
$$;
create function public.is_org_owner(org uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.organizations where id=org and owner_id=auth.uid());
$$;
revoke all on function public.is_org_member(uuid),public.is_org_owner(uuid) from public;
grant execute on function public.is_org_member(uuid),public.is_org_owner(uuid) to authenticated;
create function public.create_workspace(workspace_name text) returns uuid language plpgsql security definer set search_path = '' as $$
declare org uuid;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  insert into public.organizations(name,owner_id) values(workspace_name,auth.uid()) returning id into org;
  insert into public.organization_members values(org,auth.uid(),'owner');
  return org;
end; $$;
revoke all on function public.create_workspace(text) from public;
grant execute on function public.create_workspace(text) to authenticated;
create table public.agents (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
  name text not null, template text not null check(template in ('Supervisor','Sales','Booking')), instructions text not null,
  status text not null default 'active' check(status in ('active','paused')), model_config jsonb not null default '{}',
  tool_limit integer not null default 4 check(tool_limit between 1 and 10), created_at timestamptz not null default now(), unique(organization_id,id)
);
create table public.agent_tool_grants (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id), agent_id uuid not null,
  provider text not null check(provider in ('gmail','calendar')), action_key text not null check(action_key in ('gmail.send','calendar.freebusy','calendar.create')),
  access_level text not null check(access_level in ('read','write')), enabled boolean not null default true,
  foreign key(organization_id,agent_id) references public.agents(organization_id,id), unique(agent_id,action_key)
);
create table public.workflows (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
  type text not null default 'lead_to_booking', version integer not null default 1, enabled boolean not null default true,
  config jsonb not null default '{}', unique(organization_id,id)
);
create table public.tasks (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id), workflow_id uuid, agent_id uuid not null,
  initiator_id uuid not null references auth.users(id), input_json jsonb not null, idempotency_key text not null,
  status text not null check(status in ('QUEUED','PLANNING','RUNNING','WAITING_APPROVAL','EXECUTING','COMPLETED','FAILED','REJECTED','CANCELLED')),
  created_at timestamptz not null default now(), unique(organization_id,id), unique(organization_id,idempotency_key),
  foreign key(organization_id,agent_id) references public.agents(organization_id,id),
  foreign key(organization_id,workflow_id) references public.workflows(organization_id,id)
);
create table public.task_runs (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id), task_id uuid not null,
  attempt integer not null check(attempt between 1 and 3), state_json jsonb not null default '{}', started_at timestamptz not null default now(),
  completed_at timestamptz, error_code text, unique(organization_id,id),unique(task_id,attempt),
  foreign key(organization_id,task_id) references public.tasks(organization_id,id)
);
create table public.task_events (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id), run_id uuid not null,
  event_type text not null, safe_payload_json jsonb not null default '{}', timestamp timestamptz not null default now(),
  foreign key(organization_id,run_id) references public.task_runs(organization_id,id)
);
create table public.approvals (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id), run_id uuid not null,
  action_key text not null check(action_key in ('gmail.send','calendar.create')), immutable_payload_json jsonb not null, payload_hash text not null check(length(payload_hash)=64),
  status text not null default 'pending' check(status in ('pending','approved','rejected','expired')),
  expires_at timestamptz not null, reviewed_by uuid references auth.users(id), reviewed_at timestamptz,
  execution_key text not null unique, provider_receipt jsonb, foreign key(organization_id,run_id) references public.task_runs(organization_id,id)
);
create function public.freeze_approval_payload() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.immutable_payload_json is distinct from old.immutable_payload_json or new.payload_hash is distinct from old.payload_hash or new.organization_id is distinct from old.organization_id or new.run_id is distinct from old.run_id or new.action_key is distinct from old.action_key or new.execution_key is distinct from old.execution_key or new.expires_at is distinct from old.expires_at then
    raise exception 'Approval payload and identity are immutable';
  end if;
  if old.status <> 'pending' and new.status <> old.status then raise exception 'Approval is terminal'; end if;
  return new;
end; $$;
create trigger approval_immutable before update on public.approvals for each row execute function public.freeze_approval_payload();
create table public.integrations (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
  provider text not null check(provider in ('gmail','calendar')), composio_connection_id text not null unique,
  status text not null check(status in ('pending','connected','disconnected','revoked')), connected_by uuid not null references auth.users(id),
  unique(organization_id,provider)
);
create table public.knowledge_items (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
  type text not null, title text not null, content text not null, updated_at timestamptz not null default now()
);
create table public.subscriptions (
  organization_id uuid primary key references public.organizations(id), stripe_customer_id text unique, stripe_subscription_id text unique,
  price_id text, status text not null default 'free', period_end timestamptz
);
create table public.usage_records (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id), run_id uuid not null,
  model text not null, tokens_in integer not null default 0 check(tokens_in>=0), tokens_out integer not null default 0 check(tokens_out>=0),
  tool_calls integer not null default 0 check(tool_calls>=0), created_at timestamptz not null default now(),
  foreign key(organization_id,run_id) references public.task_runs(organization_id,id)
);
create table public.webhook_events (
  provider text not null, external_event_id text not null, processed_at timestamptz not null default now(), payload_digest text not null,
  primary key(provider,external_event_id)
);
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
  actor_kind text not null, actor_id uuid references auth.users(id), action text not null, resource_id uuid, created_at timestamptz not null default now()
);
create function public.deny_audit_mutation() returns trigger language plpgsql set search_path = '' as $$ begin raise exception 'Audit logs are append-only'; end; $$;
create trigger audit_append_only before update or delete on public.audit_logs for each row execute function public.deny_audit_mutation();
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
create policy org_read on public.organizations for select to authenticated using(public.is_org_member(id));
create policy member_read on public.organization_members for select to authenticated using(public.is_org_member(organization_id));
-- Membership changes and execution/configuration mutations are server-only.
do $$
declare table_name text;
begin
  foreach table_name in array array['agents','agent_tool_grants','workflows','tasks','task_runs','task_events','approvals','integrations','knowledge_items','subscriptions','usage_records','audit_logs'] loop
    execute format('alter table public.%I enable row level security',table_name);
    execute format('create policy tenant_read on public.%I for select to authenticated using(public.is_org_member(organization_id))',table_name);
    execute format('create index on public.%I(organization_id)',table_name);
  end loop;
end $$;
alter table public.webhook_events enable row level security;
grant select on all tables in schema public to authenticated;
revoke all on public.webhook_events from authenticated,anon;
-- The current simulator still stores task data in SQLite. PostgreSQL task mutation
-- RPCs and transactional quota/execution guards remain part of the data cutover.
commit;
