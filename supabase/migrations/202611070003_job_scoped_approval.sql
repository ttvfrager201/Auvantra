begin;
alter table public.ai_jobs add column job_version integer not null default 1;
alter table public.ai_jobs add column approved_limits jsonb not null default '{}';
create table public.ai_job_safe_operations(tool text primary key,toolkit text not null,resource_groups jsonb not null,name_field text,denied_arguments jsonb not null);
alter table public.ai_job_safe_operations enable row level security;
grant select on public.ai_job_safe_operations to service_role;
insert into public.ai_job_safe_operations values('MONDAY_CREATE_ITEM','monday','[["board_id"]]'::jsonb,'item_name','[]'::jsonb);
insert into public.ai_job_safe_operations values('GITHUB_CREATE_ISSUE','github','[["owner","repo"],["repository_id"]]'::jsonb,'title','[]'::jsonb);
insert into public.ai_job_safe_operations values('ASANA_CREATE_TASK','asana','[["project_id"],["projects"],["project"]]'::jsonb,'name','[]'::jsonb);
insert into public.ai_job_safe_operations values('TODOIST_CREATE_TASK','todoist','[["project_id"]]'::jsonb,'content','[]'::jsonb);
insert into public.ai_job_safe_operations values('TRELLO_CREATE_CARD','trello','[["idList"],["id_list"],["list_id"]]'::jsonb,'name','["idMembers","members"]'::jsonb);
insert into public.ai_job_safe_operations values('TRELLO_ADD_CARDS','trello','[["idList"],["id_list"],["list_id"]]'::jsonb,'name','["idMembers","members"]'::jsonb);
insert into public.ai_job_safe_operations values('GOOGLECALENDAR_CREATE_EVENT','googlecalendar','[["calendar_id"]]'::jsonb,'summary','["attendees","guests","recurrence","send_notifications","send_updates"]'::jsonb);
insert into public.ai_job_safe_operations values('NOTION_CREATE_PAGE','notion','[["parent_id"],["parent_page_id"],["parent_database_id"],["parent"]]'::jsonb,null,'["permissions","sharing"]'::jsonb);
insert into public.ai_job_safe_operations values('HUBSPOT_CREATE_CONTACT','hubspot','[[]]'::jsonb,null,'[]'::jsonb);
insert into public.ai_job_safe_operations values('GOOGLESHEETS_UPDATE_VALUES','googlesheets','[["spreadsheet_id","range"]]'::jsonb,null,'[]'::jsonb);
create function public.ai_job_operation_resource(a jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare rule public.ai_job_safe_operations;grp jsonb;key_name text;value jsonb;result jsonb;valid boolean;
begin
 select * into rule from public.ai_job_safe_operations where tool=a->>'tool' and toolkit=a->>'toolkit';
 if not found or jsonb_typeof(a->'args') is distinct from 'object' then return null;end if;
 for key_name in select jsonb_array_elements_text(rule.denied_arguments) loop
  value:=a->'args'->key_name;
  if value is not null and value not in ('null'::jsonb,'false'::jsonb,'[]'::jsonb,'{}'::jsonb,'""'::jsonb) then return null;end if;
 end loop;
 if rule.name_field is not null and (jsonb_typeof(a->'args'->rule.name_field) is distinct from 'string' or a->'args'->>rule.name_field='') then return null;end if;
 for grp in select jsonb_array_elements(rule.resource_groups) loop
  result:='{}';valid:=true;
  for key_name in select jsonb_array_elements_text(grp) loop
   value:=a->'args'->key_name;
   if value is null or value in ('null'::jsonb,'""'::jsonb,'[]'::jsonb,'{}'::jsonb) then valid:=false;exit;end if;
   result:=result||jsonb_build_object(key_name,value);
  end loop;
  if valid then return result;end if;
 end loop;
 return null;
end $$;
create function public.ai_job_operation_key(a jsonb) returns text language sql stable security definer set search_path='' as $$
 select md5(jsonb_build_object('tool',a->'tool','toolkit',a->'toolkit','accountId',a->'accountId','resource',public.ai_job_operation_resource(a),'identity',case when r.name_field is null then a->'args' else a->'args'->r.name_field end)::text) from public.ai_job_safe_operations r where r.tool=a->>'tool' and r.toolkit=a->>'toolkit';
$$;

create table public.ai_job_approval_grants (
 id uuid primary key default gen_random_uuid(),job_id uuid not null references public.ai_jobs(id),
 organization_id uuid not null,user_id uuid not null,job_version integer not null,
 status text not null default 'active' check(status in ('active','expired','revoked')),
 scope jsonb not null,manifest_hash text not null,expires_at timestamptz not null,
 operation_limit integer not null check(operation_limit between 1 and 40),used_count integer not null default 0 check(used_count between 0 and 40),
 created_at timestamptz not null default now()
);
create unique index job_one_active_grant on public.ai_job_approval_grants(job_id) where status='active';
create table public.ai_job_approval_uses (
 job_id uuid not null references public.ai_jobs(id), item_key text not null,
 grant_id uuid not null references public.ai_job_approval_grants(id),position integer not null,
 operation jsonb not null,created_at timestamptz not null default now(),primary key(job_id,item_key)
);
alter table public.ai_job_approval_grants enable row level security;
alter table public.ai_job_approval_uses enable row level security;
grant all on public.ai_job_approval_grants,public.ai_job_approval_uses to service_role;
create policy job_grant_owner_read on public.ai_job_approval_grants for select to authenticated using(user_id=auth.uid() and public.is_org_owner(organization_id));
grant select on public.ai_job_approval_grants to authenticated;
create function public.ai_job_grant_lifecycle() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.objective is distinct from old.objective or new.definition is distinct from old.definition or new.employee_id is distinct from old.employee_id or new.mode is distinct from old.mode or new.organization_id is distinct from old.organization_id or new.user_id is distinct from old.user_id then new.job_version=old.job_version+1;end if;
 if new.job_version<>old.job_version or new.status in ('cancelled','uncertain') then update public.ai_job_approval_grants set status='revoked' where job_id=old.id and status='active';
 elsif new.status='completed' then update public.ai_job_approval_grants set status='expired' where job_id=old.id and status='active';end if;
 return new;
end $$;
create trigger job_grant_lifecycle before update on public.ai_jobs for each row execute function public.ai_job_grant_lifecycle();
create function public.ai_job_operation_spec(a jsonb) returns jsonb language sql immutable set search_path='' as $$
 select jsonb_build_object('tool',a->'tool','toolkit',a->'toolkit','accountId',a->'accountId','version',a->'version','args',a->'args');
$$;
create function public.ai_job_approval_scope(p_id uuid,p_actor uuid,p_org uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.ai_jobs;g public.ai_job_approval_grants;
begin
 select * into j from public.ai_jobs where id=p_id for update;
 if not found or j.user_id is distinct from p_actor or j.organization_id is distinct from p_org or not exists(select 1 from public.organization_members where user_id=p_actor and organization_id=p_org and role='owner') then raise exception 'Job access denied';end if;
 update public.ai_job_approval_grants set status=case when expires_at<=now() then 'expired' else 'revoked' end where job_id=j.id and status='active' and (expires_at<=now() or job_version<>j.job_version or j.status in ('completed','cancelled','uncertain'));
 select * into g from public.ai_job_approval_grants where job_id=j.id and status='active';
 if not found then return null;end if;
 return to_jsonb(g)||jsonb_build_object('consumed_keys',(select coalesce(jsonb_agg(item_key),'[]') from public.ai_job_approval_uses where grant_id=g.id),'consumed_operations',(select coalesce(jsonb_agg(operation),'[]') from public.ai_job_approval_uses where grant_id=g.id));
end $$;
create function public.ai_job_scope_matches(p_id uuid,p_actor uuid,p_org uuid,p_action jsonb) returns boolean language plpgsql security definer set search_path='' as $$
declare g jsonb;j public.ai_jobs;begin
 g:=public.ai_job_approval_scope(p_id,p_actor,p_org);
 if g is null or not coalesce((p_action->>'write')::boolean,false) then return false;end if;
 if public.ai_job_operation_resource(p_action) is null or not exists(select 1 from jsonb_array_elements(g#>'{scope,actions}')a where public.ai_job_operation_spec(a)=public.ai_job_operation_spec(p_action)) then
  update public.ai_job_approval_grants set status='revoked' where id=(g->>'id')::uuid;return false;
 end if;
 return (g->>'used_count')::integer<(g->>'operation_limit')::integer and not exists(select 1 from public.ai_job_approval_uses where job_id=p_id and item_key=public.ai_job_operation_key(p_action));
end $$;
create function public.ai_job_approve_scope(p_id uuid,p_actor uuid,p_org uuid,p_expected_hash text,p_scope jsonb,p_manifest_hash text) returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.ai_jobs;a jsonb;pending jsonb;key_name text;g public.ai_job_approval_grants;n integer;begin
 select * into j from public.ai_jobs where id=p_id for update;
 if not found or j.user_id is distinct from p_actor or j.organization_id is distinct from p_org or not exists(select 1 from public.organization_members where user_id=p_actor and organization_id=p_org and role='owner') then raise exception 'Job access denied';end if;
 if j.status<>'waiting_approval' or j.state->>'pendingHash' is distinct from p_expected_hash or (j.state->>'approvalExpires')::timestamptz<=now() then raise exception 'Approval is unavailable or changed';end if;
 if p_scope->>'jobId' is distinct from j.id::text or p_scope->>'organizationId' is distinct from p_org::text or p_scope->>'userId' is distinct from p_actor::text or (p_scope->>'jobVersion')::integer is distinct from j.job_version or p_scope->'definition' is distinct from j.definition or p_scope->>'objective' is distinct from j.objective then raise exception 'Job approval scope changed';end if;
 if exists(select 1 from public.ai_job_steps where job_id=j.id and status='dispatched' and coalesce((action->>'write')::boolean,false)) then raise exception 'An external write is unresolved';end if;
 if jsonb_typeof(p_scope) is distinct from 'object' or jsonb_typeof(p_scope->'actions') is distinct from 'array' or jsonb_typeof(p_scope->'requestedNames') is distinct from 'array' or jsonb_typeof(p_scope->'limits') is distinct from 'object' then raise exception 'Invalid job approval specification';end if;
 pending:=j.state->'pending';n:=jsonb_array_length(p_scope->'actions');
 if public.ai_job_operation_resource(pending) is null or p_scope->>'tool' is distinct from pending->>'tool' or p_scope->>'toolkit' is distinct from pending->>'toolkit' or not coalesce((pending->>'write')::boolean,false) or not coalesce((pending->>'approval')::boolean,false) or p_scope->>'accountId' is distinct from pending->>'accountId' or p_scope->'resource' is distinct from public.ai_job_operation_resource(pending) or n not between 1 and 40 or (p_scope->>'operationLimit')::integer is distinct from n then raise exception 'Job approval permits exact registered routine operations only';end if;
 if (p_scope->>'expiresAt')::timestamptz is distinct from (j.state->>'approvalExpires')::timestamptz or (p_scope->>'expiresAt')::timestamptz>now()+interval '24 hours 1 minute' then raise exception 'Invalid job approval expiration';end if;
 if not exists(select 1 from jsonb_array_elements(j.definition->'accounts')acct(value) where acct.value->>'toolkit'=pending->>'toolkit' and acct.value->>'accountId'=pending->>'accountId') then raise exception 'Job account changed';end if;
 if not exists(select 1 from jsonb_array_elements(p_scope->'actions')entry(value) where public.ai_job_operation_spec(entry.value)=public.ai_job_operation_spec(pending)) then raise exception 'Current action is missing from approval';end if;
 if (select count(distinct public.ai_job_operation_key(entry.value)) from jsonb_array_elements(p_scope->'actions')entry(value))<>n then raise exception 'Duplicate approved item';end if;
 for a in select value from jsonb_array_elements(p_scope->'actions') loop
  if a->>'tool' is distinct from pending->>'tool' or a->>'toolkit' is distinct from pending->>'toolkit' or a->>'accountId' is distinct from pending->>'accountId' or a->>'version' is distinct from pending->>'version' or a->>'version'='latest' or public.ai_job_operation_resource(a) is null or public.ai_job_operation_resource(a) is distinct from p_scope->'resource' or not coalesce((a->>'write')::boolean,false) or not coalesce((a->>'approval')::boolean,false) or exists(select 1 from public.ai_job_approval_uses where job_id=j.id and item_key=public.ai_job_operation_key(a)) or exists(select 1 from public.ai_job_steps past where past.job_id=j.id and past.position<>j.cursor and past.dispatch_token is not null and public.ai_job_operation_key(past.action)=public.ai_job_operation_key(a)) then raise exception 'Approved operation exceeds scope or was already reserved';end if;
 end loop;
 if p_scope#>>'{limits,steps}' is null or p_scope#>>'{limits,toolCalls}' is null or p_scope#>>'{limits,externalActions}' is null then raise exception 'Invalid job approval limits';end if;
 if (p_scope#>>'{limits,steps}')::integer not between j.cursor+n and 40 or (p_scope#>>'{limits,toolCalls}')::integer not between j.tool_calls+n and 40 or (p_scope#>>'{limits,externalActions}')::integer not between j.external_actions+n and 40 then raise exception 'Invalid job approval limits';end if;
 update public.ai_job_approval_grants set status='revoked' where job_id=j.id and status='active';
 insert into public.ai_job_approval_grants(job_id,organization_id,user_id,job_version,scope,manifest_hash,expires_at,operation_limit) values(j.id,p_org,p_actor,j.job_version,p_scope,p_manifest_hash,(p_scope->>'expiresAt')::timestamptz,n) returning * into g;
 update public.ai_jobs set approved_limits=p_scope->'limits',status='queued',lease_token=null,lease_until=null,available_at=now(),error=null where id=j.id returning * into j;
 perform public.ai_job_log(j,'approve_job','Job-scoped approval granted for '||n||' exact remaining routine operations.');return to_jsonb(j);
end $$;

create or replace function public.ai_job_mutate(p_id uuid,p_token uuid,p_operation text,p_payload jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.ai_jobs; a jsonb; s public.ai_job_steps; n integer; mx integer; changed integer; g public.ai_job_approval_grants; scoped boolean:=false; begin
 select * into j from public.ai_jobs where id=p_id for update;
 if not found then raise exception 'Job not found'; end if;
 -- Controls use verified server identity, checked again against authoritative membership.
 if p_operation in ('pause','resume','cancel','retry','approve','reject','edit') then
  if j.user_id::text is distinct from p_payload->>'actor' or j.organization_id::text is distinct from p_payload->>'organization' or not exists(select 1 from public.organization_members where organization_id=j.organization_id and user_id=j.user_id and role='owner') then raise exception 'Job access denied'; end if;
  if p_operation='edit' then update public.ai_job_approval_grants set status='revoked' where job_id=j.id and status='active'; j.job_version=j.job_version+1; end if;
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
  select * into g from public.ai_job_approval_grants where job_id=j.id and job_version=j.job_version and status='active' and expires_at>now();
  if p_operation='end_scope' then
   update public.ai_job_approval_grants set status='expired' where job_id=j.id and status='active';j.status='queued';
  elsif p_operation='charge' then
   n=coalesce((p_payload->>'count')::integer,1); if n<1 then raise exception 'Invalid charge'; end if;
   if p_payload->>'kind'='model' then j.model_calls=j.model_calls+n; mx=(j.definition#>>'{limits,modelCalls}')::integer; if j.model_calls>mx then raise exception 'Gemini request budget reached'; end if;
   elsif p_payload->>'kind'='tool' then j.tool_calls=j.tool_calls+n; mx=greatest((j.definition#>>'{limits,toolCalls}')::integer,coalesce((j.approved_limits->>'toolCalls')::integer,0)); if j.tool_calls>mx then raise exception 'Tool request budget reached'; end if;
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
   if not exists(select 1 from public.ai_job_steps where job_id=j.id and position=j.cursor and status='prepared' and action=a) then raise exception 'Prepared action is missing, changed or already dispatched';end if;
   if (a->>'write')::boolean and g.id is not null and public.ai_job_scope_matches(j.id,j.user_id,j.organization_id,a) then
    insert into public.ai_job_approval_uses(job_id,item_key,grant_id,position,operation) values(j.id,public.ai_job_operation_key(a),g.id,j.cursor,public.ai_job_operation_spec(a));
    update public.ai_job_approval_grants set used_count=used_count+1 where id=g.id and used_count<operation_limit returning * into g;
    if not found then raise exception 'Job approval operation limit reached';end if;scoped=true;
   end if;
   if (a->>'approval')::boolean and not scoped and (j.state->>'approvedHash' is distinct from j.state->>'pendingHash' or (j.state->>'approvalExpires')::timestamptz<=now()) then raise exception 'Fresh approval is required'; end if;
   if (a->>'write')::boolean then
    j.external_actions=j.external_actions+1;
    if j.external_actions>greatest(coalesce((j.definition#>>'{limits,externalActions}')::integer,(j.definition#>>'{limits,steps}')::integer),coalesce((j.approved_limits->>'externalActions')::integer,0)) then raise exception 'External action budget reached'; end if;
    insert into public.ai_job_effects(organization_id,user_id,account_id,fingerprint,source_key,job_id,position) values(j.organization_id,j.user_id,a->>'accountId',p_payload->>'fingerprint',p_payload->>'sourceKey',j.id,j.cursor) on conflict do nothing;
    get diagnostics changed=row_count; if changed<>1 then raise exception 'This external action or source was already dispatched. Inspect its previous result.'; end if;
   end if;
   update public.ai_job_steps set status='dispatched',dispatch_token=p_token,updated_at=now() where job_id=j.id and position=j.cursor;
  elsif p_operation in ('receipt','processed','failure','advance') then
   if p_operation='advance' and not exists(select 1 from public.ai_job_steps where job_id=j.id and position=j.cursor and status='completed') then raise exception 'No completed receipt to resume'; end if;
   if p_operation='processed' then update public.ai_job_steps set output=p_payload->'output',status='completed',updated_at=now() where job_id=j.id and position=j.cursor;
   elsif p_operation='failure' then insert into public.ai_job_steps(job_id,position,organization_id,user_id,status,error,output) values(j.id,j.cursor,j.organization_id,j.user_id,'failed',p_payload->>'error',jsonb_build_object('diagnostic',p_payload->'diagnostic')) on conflict(job_id,position) do update set status='failed',error=excluded.error,output=excluded.output,updated_at=now(); end if;
   j.cursor=j.cursor+1; j.state='{}'; j.status='queued';
   j.attempts=case when p_operation='failure' then j.attempts+1 else 0 end;
   j.available_at=now()+make_interval(secs=>coalesce((p_payload->>'delay')::integer,0));
  elsif p_operation='finish' then
   if p_payload->>'status' not in ('completed','blocked','uncertain') then raise exception 'Invalid terminal state'; end if;
   j.status=p_payload->>'status'; j.error=p_payload->>'error';
   j.state=jsonb_set(j.state,'{outcome}',to_jsonb(coalesce(p_payload->>'outcome',p_payload->>'status')));
  elsif p_operation='release' then j.status='queued';
  else raise exception 'Unknown job operation'; end if;
  j.runtime_ms=j.runtime_ms+coalesce((p_payload->>'elapsed')::bigint,0);
  if p_payload ? 'message' then perform public.ai_job_log(j,p_operation,p_payload->>'message'); end if;
  if j.status<>'running' then j.lease_token=null; j.lease_until=null;
  else j.lease_until=now()+interval '3 minutes'; end if;
 end if;
 update public.ai_jobs set job_version=j.job_version,status=j.status,state=j.state,cursor=j.cursor,model_calls=j.model_calls,tool_calls=j.tool_calls,external_actions=j.external_actions,runtime_ms=j.runtime_ms,attempts=j.attempts,lease_token=j.lease_token,lease_until=j.lease_until,available_at=j.available_at,error=j.error,updated_at=now() where id=j.id returning * into j;
 return to_jsonb(j);
end $$;
revoke all on function public.ai_job_operation_resource(jsonb),public.ai_job_operation_key(jsonb),public.ai_job_operation_spec(jsonb),public.ai_job_approval_scope(uuid,uuid,uuid),public.ai_job_scope_matches(uuid,uuid,uuid,jsonb),public.ai_job_approve_scope(uuid,uuid,uuid,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.ai_job_approval_scope(uuid,uuid,uuid),public.ai_job_scope_matches(uuid,uuid,uuid,jsonb),public.ai_job_approve_scope(uuid,uuid,uuid,text,jsonb,text) to service_role;
commit;
