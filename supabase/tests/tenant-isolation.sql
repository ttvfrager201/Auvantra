-- Real database roles, no app filters. All synthetic users/data are rolled back.
begin;
create temporary table test_context(label text primary key,id uuid not null);
grant all on test_context to authenticated;
insert into test_context values('user_a',gen_random_uuid()),('user_b',gen_random_uuid()),('member',gen_random_uuid());
insert into auth.users(id,email) select id,'agentos-rls-'||id::text||'@example.invalid' from test_context;
set local role authenticated;
select set_config('request.jwt.claim.sub',(select id::text from test_context where label='user_a'),true);
insert into test_context select 'org_a',public.create_workspace('AgentOS isolation A');
select set_config('request.jwt.claim.sub',(select id::text from test_context where label='user_b'),true);
insert into test_context select 'org_b',public.create_workspace('AgentOS isolation B');
reset role;
insert into test_context select 'agent_a',id from public.agents where organization_id=(select id from test_context where label='org_a') limit 1;
insert into test_context select 'agent_b',id from public.agents where organization_id=(select id from test_context where label='org_b') limit 1;
insert into public.organization_members select (select id from test_context where label='org_a'),id,'member' from test_context where label='member';

-- Populate every tenant-scoped table, so the cross-tenant checks cannot pass
-- merely because a table is empty.
do $$
declare suffix text; org uuid; agent uuid; owner_id uuid; workflow uuid; task uuid; run uuid;
begin
  foreach suffix in array array['a','b'] loop
    select id into org from test_context where label='org_'||suffix;
    select id into agent from test_context where label='agent_'||suffix;
    select id into owner_id from test_context where label='user_'||suffix;
    insert into public.workflows(organization_id) values(org) returning id into workflow;
    insert into public.tasks(organization_id,workflow_id,agent_id,initiator_id,input_json,idempotency_key,status)
      values(org,workflow,agent,owner_id,'{}','rls-fixture','WAITING_APPROVAL') returning id into task;
    insert into public.task_runs(organization_id,task_id,attempt) values(org,task,1) returning id into run;
    insert into public.task_events(organization_id,run_id,event_type) values(org,run,'TEST');
    insert into public.approvals(organization_id,run_id,action_key,immutable_payload_json,payload_hash,expires_at,execution_key)
      values(org,run,'gmail.send','{}',repeat('a',64),now()+interval '1 day',gen_random_uuid()::text);
    insert into public.integrations(organization_id,provider,composio_connection_id,status,connected_by)
      values(org,'gmail',gen_random_uuid()::text,'connected',owner_id);
    insert into public.knowledge_items(organization_id,type,title,content) values(org,'faq','Private fixture','Synthetic');
    insert into public.subscriptions(organization_id) values(org);
    insert into public.usage_records(organization_id,run_id,model) values(org,run,'test');
  end loop;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub',(select id::text from test_context where label='user_a'),true);
do $$
declare table_name text; own_count integer; other_count integer; org uuid; agent uuid;
begin
  if (select count(*) from public.organizations where id=(select id from test_context where label='org_a'))<>1 then raise exception 'Own organization hidden'; end if;
  if (select count(*) from public.organizations where id=(select id from test_context where label='org_b'))<>0 then raise exception 'Other organization exposed'; end if;
  foreach table_name in array array['organization_members','agents','agent_tool_grants','workflows','tasks','task_runs','task_events','approvals','integrations','knowledge_items','subscriptions','usage_records','audit_logs'] loop
    execute format('select count(*) from public.%I where organization_id=$1',table_name) into own_count using (select id from test_context where label='org_a');
    execute format('select count(*) from public.%I where organization_id=$1',table_name) into other_count using (select id from test_context where label='org_b');
    if own_count=0 or other_count<>0 then raise exception 'RLS failed for % (own %, other %)',table_name,own_count,other_count; end if;
  end loop;
  begin
    perform public.update_agent((select id from test_context where label='org_b'),(select id from test_context where label='agent_b'),'{"name":"Hijacked"}');
    raise exception 'Cross-tenant RPC write succeeded';
  exception when insufficient_privilege then null; end;
  begin
    perform public.update_agent((select id from test_context where label='org_a'),(select id from test_context where label='agent_b'),'{"name":"Hijacked"}');
    raise exception 'Cross-tenant ID substitution succeeded';
  exception when no_data_found then null; end;
  begin
    perform public.create_agent((select id from test_context where label='org_a'),'Over quota','Sales','Bounded test instructions.');
    raise exception 'Free quota was bypassed';
  exception when raise_exception then if SQLERRM not like 'Employee limit reached%' then raise; end if; end;
  select id into org from test_context where label='org_a';
  perform public.set_demo_plan(org,'starter');
  select (public.create_agent(org,'Riley','Sales','Bounded test instructions.')).id into agent;
  perform public.update_agent(org,agent,'{"status":"paused","name":"Riley updated"}');
  if not exists(select 1 from public.agents where id=agent and status='paused' and name='Riley updated') then raise exception 'Employee update failed'; end if;
  perform public.archive_agent(org,agent);
  if not exists(select 1 from public.agents where id=agent and deleted_at is not null) then raise exception 'Archive failed'; end if;
  if exists(select 1 from public.agent_tool_grants where agent_id=agent and enabled) then raise exception 'Archive left tool grants enabled'; end if;
end $$;
select set_config('request.jwt.claim.sub',(select id::text from test_context where label='user_b'),true);
do $$ begin
  if exists(select 1 from public.organizations where id=(select id from test_context where label='org_a')) then raise exception 'Reverse tenant isolation failed'; end if;
  if not exists(select 1 from public.agents where id=(select id from test_context where label='agent_b')) then raise exception 'Own employee hidden'; end if;
end $$;
select set_config('request.jwt.claim.sub',(select id::text from test_context where label='member'),true);
do $$ begin
  if not exists(select 1 from public.agents where id=(select id from test_context where label='agent_a')) then raise exception 'Member read denied'; end if;
  begin
    perform public.update_agent((select id from test_context where label='org_a'),(select id from test_context where label='agent_a'),'{"name":"Promoted"}');
    raise exception 'Member write was permitted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.set_demo_plan((select id from test_context where label='org_a'),'growth');
    raise exception 'Member plan change permitted';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
-- Database immutability applies even to the trusted backend role.
do $$ begin
  begin
    delete from public.audit_logs where organization_id=(select id from test_context where label='org_a');
    raise exception 'Audit deletion permitted';
  exception when raise_exception then if SQLERRM<>'Audit logs are append-only' then raise; end if; end;
end $$;
set local role anon;
select set_config('request.jwt.claim.sub','',true);
do $$ begin
  begin
    perform public.create_workspace('Anonymous workspace');
    raise exception 'Anonymous onboarding permitted';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback;
select 'PASS: two-tenant RLS across 14 tables, owner/member/anonymous permissions, employee CRUD, quotas, tool grants, and append-only audit' as result;
