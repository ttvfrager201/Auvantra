begin;
create table public.ai_jobs (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
 user_id uuid not null references auth.users(id), employee_id uuid not null,
 objective text not null check(length(objective) between 10 and 4000), mode text not null check(mode in ('review','autopilot')),
 status text not null default 'queued' check(status in ('queued','running','waiting_approval','paused','blocked','completed','cancelled','uncertain','watching')),
 definition jsonb not null, state jsonb not null default '{}', input jsonb,
 cursor integer not null default 0, model_calls integer not null default 0, tool_calls integer not null default 0,
 external_actions integer not null default 0, runtime_ms bigint not null default 0, attempts integer not null default 0,
 lease_token uuid, lease_until timestamptz, available_at timestamptz not null default now(),
 error text, request_key text not null, parent_id uuid references public.ai_jobs(id),
 schedule jsonb, next_at timestamptz, event_instance text, event_account text,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 foreign key(organization_id,employee_id) references public.agents(organization_id,id),
 unique(organization_id,user_id,request_key)
);
create index ai_jobs_queue on public.ai_jobs(status,available_at);
create index ai_jobs_owner on public.ai_jobs(organization_id,user_id,created_at desc);
create unique index ai_jobs_event_source on public.ai_jobs(event_account,event_instance) where event_instance is not null;
create table public.ai_job_steps (
 job_id uuid not null references public.ai_jobs(id), position integer not null,
 organization_id uuid not null references public.organizations(id), user_id uuid not null references auth.users(id),
 status text not null, step jsonb, action jsonb, output jsonb, error text, dispatch_token uuid,
 updated_at timestamptz not null default now(), primary key(job_id,position)
);
create table public.ai_job_events (
 id bigint generated always as identity primary key, job_id uuid not null references public.ai_jobs(id),
 organization_id uuid not null references public.organizations(id), user_id uuid not null references auth.users(id),
 kind text not null, message text not null, created_at timestamptz not null default now()
);
create table public.ai_job_effects (
 organization_id uuid not null references public.organizations(id), user_id uuid not null references auth.users(id),
 account_id text not null, fingerprint text not null, source_key text, job_id uuid not null references public.ai_jobs(id),
 position integer not null, status text not null default 'reserved', created_at timestamptz not null default now(),
 primary key(organization_id,user_id,account_id,fingerprint), unique(organization_id,user_id,account_id,source_key)
);
create table public.ai_job_trigger_sources (
 account_id text not null, slug text not null, job_id uuid not null references public.ai_jobs(id),
 primary key(account_id,slug)
);
-- Browser clients can read only their own jobs within an owned workspace; every mutation is server-only.
do $$ declare t text; begin
 foreach t in array array['ai_jobs','ai_job_steps','ai_job_events','ai_job_effects'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('create policy job_owner_read on public.%I for select to authenticated using (user_id=auth.uid() and public.is_org_owner(organization_id))',t);
 execute format('grant select on public.%I to authenticated',t);
 execute format('grant all on public.%I to service_role',t);
 end loop;
end $$;
alter table public.ai_job_trigger_sources enable row level security;
grant all on public.ai_job_trigger_sources to service_role;
grant usage,select on sequence public.ai_job_events_id_seq to service_role;

create function public.ai_job_log(j public.ai_jobs, k text, m text) returns void language plpgsql security definer set search_path='' as $$
begin
 insert into public.ai_job_events(job_id,organization_id,user_id,kind,message) values(j.id,j.organization_id,j.user_id,k,left(m,2000));
 insert into public.audit_logs(organization_id,actor_kind,actor_id,action,resource_id) values(j.organization_id,'agent',j.user_id,'job.'||k,j.id);
end $$;

create function public.ai_job_claim() returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.ai_jobs; begin
 -- Unknown writes are terminal until an operator reconciles; reads may safely resume.
 for j in select * from public.ai_jobs where status='running' and lease_until<now() for update skip locked loop
  if exists(select 1 from public.ai_job_steps s where s.job_id=j.id and s.position=j.cursor and s.status='dispatched' and (s.action->>'write')::boolean) then
   update public.ai_jobs set status='uncertain',error='The external action outcome is unknown. Inspect the provider before retrying.',lease_token=null,lease_until=null where id=j.id;
   perform public.ai_job_log(j,'uncertain','The external action outcome is unknown. It will not be retried automatically.');
  else update public.ai_jobs set status='queued',lease_token=null,lease_until=null where id=j.id; end if;
 end loop;
 select * into j from public.ai_jobs where status='queued' and available_at<=now() order by available_at,created_at for update skip locked limit 1;
 if not found then return null; end if;
 update public.ai_jobs set status='running',lease_token=gen_random_uuid(),lease_until=now()+interval '3 minutes',updated_at=now() where id=j.id returning * into j;
 return to_jsonb(j);
end $$;

create function public.ai_job_mutate(p_id uuid,p_token uuid,p_operation text,p_payload jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.ai_jobs; a jsonb; s public.ai_job_steps; n integer; mx integer; changed integer; begin
 select * into j from public.ai_jobs where id=p_id for update;
 if not found then raise exception 'Job not found'; end if;
 -- Controls use verified server identity, checked again against authoritative membership.
 if p_operation in ('pause','resume','cancel','retry','approve','reject','edit') then
  if j.user_id::text is distinct from p_payload->>'actor' or j.organization_id::text is distinct from p_payload->>'organization' or not exists(select 1 from public.organization_members where organization_id=j.organization_id and user_id=j.user_id and role='owner') then raise exception 'Job access denied'; end if;
  if p_operation in ('approve','reject','edit') then
   if j.status<>'waiting_approval' or (j.state->>'approvalExpires')::timestamptz<=now() then raise exception 'Approval is unavailable or expired'; end if;
   if p_payload->>'expectedHash' is distinct from j.state->>'pendingHash' then raise exception 'The proposed action changed; review it again'; end if;
   if p_operation='approve' then j.state=jsonb_set(j.state,'{approvedHash}',to_jsonb(j.state->>'pendingHash')); j.status='queued';
   elsif p_operation='reject' then j.status='cancelled'; j.error='Action rejected. No external change was made.';
   else
    -- Edits can only change arguments. Identity, version and source evidence remain server-owned.
    j.state=jsonb_set(j.state,'{pending,args}',p_payload->'arguments')-'approvedHash';
    j.state=jsonb_set(j.state,'{pendingHash}',p_payload->'newHash');
    update public.ai_job_steps set action=j.state->'pending',updated_at=now() where job_id=j.id and position=j.cursor;
   end if;
  elsif p_operation='cancel' then j.status='cancelled';
  elsif p_operation='pause' then
   if j.status not in ('queued','running','watching') then raise exception 'This job cannot be paused'; end if; j.status='paused';
  elsif p_operation='resume' then
   if j.status<>'paused' then raise exception 'Only paused jobs can resume'; end if;
   if exists(select 1 from public.ai_job_steps where job_id=j.id and position=j.cursor and status='dispatched' and (action->>'write')::boolean) then raise exception 'An external write is still unresolved'; end if;
   j.status=case when j.event_instance is not null then 'watching' else 'queued' end;
  else
   if j.status<>'blocked' then raise exception 'Only blocked jobs can retry. Unknown writes require reconciliation.'; end if;
   if exists(select 1 from public.ai_job_steps where job_id=j.id and position=j.cursor and status='dispatched' and (action->>'write')::boolean) then raise exception 'An external write is unresolved'; end if;
   j.status='queued'; j.error=null;
  end if;
  j.lease_token=null; j.lease_until=null; j.available_at=now();
  perform public.ai_job_log(j,p_operation,case p_operation when 'approve' then 'Action approved. The employee will resume.' when 'edit' then 'Proposed content edited. Review the updated action before approving.' else initcap(p_operation)||' requested.' end);
 else
  if p_operation='receipt' then
   -- Retain late receipts after cancellation without reviving the cancelled job.
   select * into s from public.ai_job_steps where job_id=j.id and position=(p_payload->>'position')::integer for update;
   if s.dispatch_token is distinct from p_token then raise exception 'Receipt does not match the dispatched operation'; end if;
   update public.ai_job_steps set output=p_payload->'output',status='completed',updated_at=now() where job_id=j.id and position=s.position;
   update public.ai_job_effects set status='confirmed' where job_id=j.id and position=s.position;
   if j.status<>'running' or j.lease_token is distinct from p_token then return to_jsonb(j); end if;
  elsif j.status<>'running' or j.lease_token is distinct from p_token or j.lease_until<=now() then raise exception 'Execution lease is no longer active'; end if;
  if p_operation='charge' then
   n=coalesce((p_payload->>'count')::integer,1); if n<1 then raise exception 'Invalid charge'; end if;
   if p_payload->>'kind'='model' then j.model_calls=j.model_calls+n; mx=(j.definition#>>'{limits,modelCalls}')::integer; if j.model_calls>mx then raise exception 'Gemini request budget reached'; end if;
   elsif p_payload->>'kind'='tool' then j.tool_calls=j.tool_calls+n; mx=(j.definition#>>'{limits,toolCalls}')::integer; if j.tool_calls>mx then raise exception 'Tool request budget reached'; end if;
   else raise exception 'Unknown budget'; end if;
  elsif p_operation='plan' then
   j.state=jsonb_set(j.state,'{planned}',p_payload->'step');
   insert into public.ai_job_steps(job_id,position,organization_id,user_id,status,step) values(j.id,j.cursor,j.organization_id,j.user_id,'planned',p_payload->'step') on conflict(job_id,position) do update set step=excluded.step;
  elsif p_operation='prepare' then
   j.state=jsonb_set(j.state,'{pending}',p_payload->'action');
   j.state=jsonb_set(j.state,'{pendingHash}',p_payload->'hash');
   update public.ai_job_steps set action=p_payload->'action',status='prepared',updated_at=now() where job_id=j.id and position=j.cursor;
  elsif p_operation='review' then
   j.status='waiting_approval'; j.state=jsonb_set(j.state,'{approvalExpires}',to_jsonb((now()+interval '24 hours')::text));
  elsif p_operation='dispatch' then
   a=j.state->'pending'; if a is null then raise exception 'No prepared action'; end if;
   if (a->>'approval')::boolean and (j.state->>'approvedHash' is distinct from j.state->>'pendingHash' or (j.state->>'approvalExpires')::timestamptz<=now()) then raise exception 'Fresh approval is required'; end if;
   if (a->>'write')::boolean then
    j.external_actions=j.external_actions+1;
    if j.external_actions>coalesce((j.definition#>>'{limits,externalActions}')::integer,(j.definition#>>'{limits,steps}')::integer) then raise exception 'External action budget reached'; end if;
    insert into public.ai_job_effects(organization_id,user_id,account_id,fingerprint,source_key,job_id,position) values(j.organization_id,j.user_id,a->>'accountId',p_payload->>'fingerprint',p_payload->>'sourceKey',j.id,j.cursor) on conflict do nothing;
    get diagnostics changed=row_count; if changed<>1 then raise exception 'This external action or source was already dispatched. Inspect its previous result.'; end if;
   end if;
   update public.ai_job_steps set status='dispatched',dispatch_token=p_token,updated_at=now() where job_id=j.id and position=j.cursor;
  elsif p_operation in ('receipt','processed','failure','advance') then
   if p_operation='advance' and not exists(select 1 from public.ai_job_steps where job_id=j.id and position=j.cursor and status='completed') then raise exception 'No completed receipt to resume'; end if;
   if p_operation='processed' then update public.ai_job_steps set output=p_payload->'output',status='completed',updated_at=now() where job_id=j.id and position=j.cursor;
   elsif p_operation='failure' then insert into public.ai_job_steps(job_id,position,organization_id,user_id,status,error) values(j.id,j.cursor,j.organization_id,j.user_id,'failed',p_payload->>'error') on conflict(job_id,position) do update set status='failed',error=excluded.error,updated_at=now(); end if;
   j.cursor=j.cursor+1; j.state='{}'; j.status='queued';
   j.attempts=case when p_operation='failure' then j.attempts+1 else 0 end;
   j.available_at=now()+make_interval(secs=>coalesce((p_payload->>'delay')::integer,0));
  elsif p_operation='finish' then
   if p_payload->>'status' not in ('completed','blocked','uncertain') then raise exception 'Invalid terminal state'; end if;
   j.status=p_payload->>'status'; j.error=p_payload->>'error';
  elsif p_operation='release' then j.status='queued';
  else raise exception 'Unknown job operation'; end if;
  j.runtime_ms=j.runtime_ms+coalesce((p_payload->>'elapsed')::bigint,0);
  if p_payload ? 'message' then perform public.ai_job_log(j,p_operation,p_payload->>'message'); end if;
  if j.status<>'running' then j.lease_token=null; j.lease_until=null;
  else j.lease_until=now()+interval '3 minutes'; end if;
 end if;
 update public.ai_jobs set status=j.status,state=j.state,cursor=j.cursor,model_calls=j.model_calls,tool_calls=j.tool_calls,external_actions=j.external_actions,runtime_ms=j.runtime_ms,attempts=j.attempts,lease_token=j.lease_token,lease_until=j.lease_until,available_at=j.available_at,error=j.error,updated_at=now() where id=j.id returning * into j;
 return to_jsonb(j);
end $$;

create function public.ai_job_schedule(p_id uuid,p_due timestamptz,p_next timestamptz,p_event text default null,p_input jsonb default null) returns uuid language plpgsql security definer set search_path='' as $$
declare j public.ai_jobs; result uuid; begin
 select * into j from public.ai_jobs where id=p_id for update;
 if not found or j.status in ('paused','cancelled') then return null; end if;
 if p_event is null and (j.next_at is distinct from p_due or p_due>now()) then return null; end if;
 insert into public.ai_jobs(organization_id,user_id,employee_id,objective,mode,definition,request_key,parent_id,input)
 values(j.organization_id,j.user_id,j.employee_id,j.objective,j.mode,j.definition,coalesce(p_event,'schedule:'||p_due::text)||':'||j.id,j.id,p_input)
 on conflict(organization_id,user_id,request_key) do nothing returning id into result;
 if p_event is null then update public.ai_jobs set next_at=p_next where id=j.id; end if;
 if result is not null then perform public.ai_job_log(j,'scheduled','A new job run was queued.'); end if;
 return result;
end $$;
-- RPCs have no anonymous/authenticated execution path. HTTP handlers verify identity first.
revoke all on function public.ai_job_log(public.ai_jobs,text,text), public.ai_job_claim(),public.ai_job_mutate(uuid,uuid,text,jsonb),public.ai_job_schedule(uuid,timestamptz,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.ai_job_log(public.ai_jobs,text,text), public.ai_job_claim(),public.ai_job_mutate(uuid,uuid,text,jsonb),public.ai_job_schedule(uuid,timestamptz,timestamptz,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
