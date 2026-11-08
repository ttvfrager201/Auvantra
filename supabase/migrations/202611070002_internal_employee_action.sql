begin;
create table public.employee_creation_requests (
 organization_id uuid not null references public.organizations(id),
 actor_id uuid not null references auth.users(id), request_key text not null,
 names jsonb not null, result jsonb not null,
 created_at timestamptz not null default now(),
 primary key(organization_id,actor_id,request_key)
);
alter table public.employee_creation_requests enable row level security;
-- Only the authenticated owner RPC can read/write idempotency records.
create function public.create_agents_batch(p_organization_id uuid,p_names jsonb,p_request_key text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare org public.organizations; previous public.employee_creation_requests;
 item jsonb; employee public.agents; result jsonb := '[]';
begin
 select * into org from public.organizations where id=p_organization_id for update;
 if not found or auth.uid() is null or org.owner_id<>auth.uid() then raise exception 'Owner authorization required' using errcode='42501';end if;
 if p_names is null or p_request_key is null or length(p_request_key) not between 1 and 200 or jsonb_typeof(p_names)<>'array' or jsonb_array_length(p_names) not between 1 and 100 then raise exception 'Invalid employee request' using errcode='23514';end if;
 if exists(select 1 from jsonb_array_elements(p_names) n where jsonb_typeof(n)<>'string' or length(btrim(n#>>'{}')) not between 1 and 60) or
 (select count(distinct lower(btrim(n#>>'{}'))) from jsonb_array_elements(p_names)n)<>jsonb_array_length(p_names) then raise exception 'Employee names must be unique and valid' using errcode='23514';end if;
 select * into previous from public.employee_creation_requests where organization_id=org.id and actor_id=auth.uid() and request_key=p_request_key;
 if found then
  if previous.names<>p_names then raise exception 'Employee request changed; use a new request' using errcode='P0001';end if;
  return previous.result;
 end if;
 if exists(select 1 from public.agents a join jsonb_array_elements_text(p_names)n(name) on lower(btrim(a.name))=lower(btrim(n.name)) where a.organization_id=org.id and a.deleted_at is null) then raise exception 'An employee with one of these names already exists. No employees were created.' using errcode='P0001';end if;
 -- Same organization lock and existing capacity/owner checks; any failure rolls back the entire batch.
 for item in select value from jsonb_array_elements(p_names) loop
  employee := public.create_agent(org.id,item#>>'{}','Supervisor','Assist with authorized workspace tasks. Require review before external writes.','paused',4);
  result := result || jsonb_build_array(to_jsonb(employee));
 end loop;
 insert into public.employee_creation_requests values(org.id,auth.uid(),p_request_key,p_names,result,now());
 return result;
end $$;
revoke all on function public.create_agents_batch(uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.create_agents_batch(uuid,jsonb,text) to authenticated;
commit;

-- Trusted worker entry point. Validate the actual workspace owner before binding
-- auth.uid() for the existing authenticated employee-management service.
create function public.create_agents_batch_for_owner(p_organization_id uuid,p_actor_id uuid,p_names jsonb,p_request_key text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare previous text; result jsonb;
begin
 if not exists(select 1 from public.organizations where id=p_organization_id and owner_id=p_actor_id) then raise exception 'Owner authorization required' using errcode='42501';end if;
 previous:=current_setting('request.jwt.claim.sub',true);
 perform set_config('request.jwt.claim.sub',p_actor_id::text,true);
 result:=public.create_agents_batch(p_organization_id,p_names,p_request_key);
 perform set_config('request.jwt.claim.sub',coalesce(previous,''),true);
 return result;
end $$;
revoke all on function public.create_agents_batch_for_owner(uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.create_agents_batch_for_owner(uuid,uuid,jsonb,text) to service_role;

create function public.check_employee_creation_capacity(p_organization_id uuid,p_actor_id uuid,p_names jsonb,p_request_key text)
returns void language plpgsql security definer set search_path='' as $$
declare org public.organizations;
begin
 select * into org from public.organizations where id=p_organization_id;
 if not found or org.owner_id<>p_actor_id then raise exception 'Owner authorization required' using errcode='42501';end if;
 if exists(select 1 from public.employee_creation_requests where organization_id=org.id and actor_id=p_actor_id and request_key=p_request_key and names=p_names) then return;end if;
 if (select count(*) from public.agents where organization_id=org.id and deleted_at is null)+jsonb_array_length(p_names)>public.agent_capacity(org.demo_plan) then raise exception 'Employee limit reached. Your plan does not have enough available employee slots. No employees were created.' using errcode='P0001';end if;
end $$;
revoke all on function public.check_employee_creation_capacity(uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.check_employee_creation_capacity(uuid,uuid,jsonb,text) to service_role;
