begin;
alter table public.organizations add column demo_plan text not null default 'free' check (demo_plan in ('free','starter','growth'));
alter table public.organizations add column agents_initialized boolean not null default false;
alter table public.agents add column deleted_at timestamptz;
alter table public.agents add constraint agent_name_length check (length(btrim(name)) between 1 and 60);
alter table public.agents add constraint agent_instructions_length check (length(instructions) between 10 and 3000);

create function public.agent_capacity(plan text) returns integer language sql immutable set search_path='' as $$
  select case plan when 'free' then 1 when 'starter' then 3 when 'growth' then 10 else 0 end;
$$;

create function public.record_agent_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if TG_OP='INSERT' then
    insert into public.agent_tool_grants(organization_id,agent_id,provider,action_key,access_level)
    values (new.organization_id,new.id,'gmail','gmail.send','write'),
      (new.organization_id,new.id,'calendar','calendar.freebusy','read'),
      (new.organization_id,new.id,'calendar','calendar.create','write');
  elsif new.deleted_at is not null then
    update public.agent_tool_grants set enabled=false where agent_id=new.id and organization_id=new.organization_id;
  end if;
  insert into public.audit_logs(organization_id,actor_kind,actor_id,action,resource_id)
  values(new.organization_id,case when auth.uid() is null then 'system' else 'user' end,auth.uid(),
    case when TG_OP='INSERT' then 'employee.created' when new.deleted_at is not null then 'employee.archived' else 'employee.updated' end,new.id);
  return new;
end $$;
create trigger agent_change after insert or update on public.agents for each row execute function public.record_agent_change();

create function public.initialize_agents(p_organization_id uuid,p_agents jsonb default '[]',p_plan text default 'free')
returns void language plpgsql security definer set search_path='' as $$
declare org public.organizations; item jsonb;
begin
  select * into org from public.organizations where id=p_organization_id for update;
  if not found or auth.uid() is null or org.owner_id<>auth.uid() then raise exception 'Owner authorization required' using errcode='42501'; end if;
  if org.agents_initialized then return; end if;
  if exists(select 1 from public.agents where organization_id=org.id) then
    update public.organizations set agents_initialized=true where id=org.id; return;
  end if;
  if p_plan not in ('free','starter','growth') or jsonb_typeof(p_agents)<>'array' or jsonb_array_length(p_agents)>public.agent_capacity(p_plan) then
    raise exception 'Invalid employee import or demo plan' using errcode='23514';
  end if;
  for item in select value from jsonb_array_elements(p_agents) loop
    insert into public.agents(id,organization_id,name,template,instructions,status,tool_limit)
    values((item->>'id')::uuid,org.id,item->>'name',item->>'role',item->>'instructions',item->>'status',(item->>'toolLimit')::integer);
  end loop;
  if jsonb_array_length(p_agents)=0 then
    insert into public.agents(organization_id,name,template,instructions) values(org.id,'Alex','Supervisor','Route inquiries to sales and booking. Require owner approval for every external action.');
  end if;
  update public.organizations set agents_initialized=true,demo_plan=p_plan where id=org.id;
end $$;

create function public.seed_workspace_agent() returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into public.agents(organization_id,name,template,instructions) values(new.id,'Alex','Supervisor','Route inquiries to sales and booking. Require owner approval for every external action.');
  update public.organizations set agents_initialized=true where id=new.id;
  return new;
end $$;
create trigger workspace_first_employee after insert on public.organizations for each row execute function public.seed_workspace_agent();

create function public.create_agent(p_organization_id uuid,p_name text,p_template text,p_instructions text,p_status text default 'active',p_tool_limit integer default 4)
returns public.agents language plpgsql security definer set search_path='' as $$
declare org public.organizations; result public.agents;
begin
  select * into org from public.organizations where id=p_organization_id for update;
  if not found or auth.uid() is null or org.owner_id<>auth.uid() then raise exception 'Owner authorization required' using errcode='42501'; end if;
  if not org.agents_initialized then perform public.initialize_agents(org.id); end if;
  if (select count(*) from public.agents where organization_id=org.id and deleted_at is null)>=public.agent_capacity(org.demo_plan) then
    raise exception 'Employee limit reached. Change your demo plan in Billing.' using errcode='P0001';
  end if;
  insert into public.agents(organization_id,name,template,instructions,status,tool_limit)
  values(org.id,btrim(p_name),p_template,p_instructions,p_status,p_tool_limit) returning * into result;
  return result;
end $$;

create function public.update_agent(p_organization_id uuid,p_agent_id uuid,p_changes jsonb)
returns public.agents language plpgsql security definer set search_path='' as $$
declare result public.agents;
begin
  if auth.uid() is null or not public.is_org_owner(p_organization_id) then raise exception 'Owner authorization required' using errcode='42501'; end if;
  if jsonb_typeof(p_changes)<>'object' or exists(select 1 from jsonb_object_keys(p_changes) k where k not in ('name','role','instructions','status','toolLimit')) then raise exception 'Invalid employee fields' using errcode='23514'; end if;
  update public.agents set name=coalesce(btrim(p_changes->>'name'),name),template=coalesce(p_changes->>'role',template),
    instructions=coalesce(p_changes->>'instructions',instructions),status=coalesce(p_changes->>'status',status),tool_limit=coalesce((p_changes->>'toolLimit')::integer,tool_limit)
  where id=p_agent_id and organization_id=p_organization_id and deleted_at is null returning * into result;
  if not found then raise exception 'Employee not found' using errcode='P0002'; end if;
  return result;
end $$;

create function public.archive_agent(p_organization_id uuid,p_agent_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_org_owner(p_organization_id) then raise exception 'Owner authorization required' using errcode='42501'; end if;
  update public.agents set deleted_at=now(),status='paused' where id=p_agent_id and organization_id=p_organization_id and deleted_at is null;
  if not found then raise exception 'Employee not found' using errcode='P0002'; end if;
end $$;

create function public.set_demo_plan(p_organization_id uuid,p_plan text)
returns void language plpgsql security definer set search_path='' as $$
declare org public.organizations;
begin
  select * into org from public.organizations where id=p_organization_id for update;
  if not found or auth.uid() is null or org.owner_id<>auth.uid() then raise exception 'Owner authorization required' using errcode='42501'; end if;
  if p_plan not in ('free','starter','growth') then raise exception 'Invalid demo plan' using errcode='23514'; end if;
  if (select count(*) from public.agents where organization_id=org.id and deleted_at is null)>public.agent_capacity(p_plan) then raise exception 'This plan has fewer employee slots than your workspace currently uses.' using errcode='P0001'; end if;
  update public.organizations set demo_plan=p_plan where id=org.id;
  insert into public.audit_logs(organization_id,actor_kind,actor_id,action) values(org.id,'user',auth.uid(),'demo_plan.'||p_plan);
end $$;

-- Reads remain covered by the original tenant RLS policies. All mutations use
-- owner-checked functions; no service-role key or client write policies needed.
revoke all on function public.agent_capacity(text),public.record_agent_change(),public.seed_workspace_agent(),public.initialize_agents(uuid,jsonb,text),public.create_agent(uuid,text,text,text,text,integer),public.update_agent(uuid,uuid,jsonb),public.archive_agent(uuid,uuid),public.set_demo_plan(uuid,text) from public,anon,authenticated;
grant execute on function public.initialize_agents(uuid,jsonb,text),public.create_agent(uuid,text,text,text,text,integer),public.update_agent(uuid,uuid,jsonb),public.archive_agent(uuid,uuid),public.set_demo_plan(uuid,text) to authenticated;
commit;
