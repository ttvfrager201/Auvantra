begin;
-- Raise the historical default modestly; retain the existing 1..10 constraint and other custom values.
alter table public.agents alter column tool_limit set default 8;
update public.agents set tool_limit=8 where tool_limit=4 and deleted_at is null;
create or replace function public.create_agent(p_organization_id uuid,p_name text,p_template text,p_instructions text,p_status text default 'active',p_tool_limit integer default 8)
returns public.agents language plpgsql security definer set search_path='' as $$
declare result public.agents;
begin
 perform 1 from public.organizations where id=p_organization_id and owner_id=auth.uid() for update;
 if not found then raise exception 'Owner authorization required' using errcode='42501'; end if;
 perform public.ai_current_plan(p_organization_id);
 insert into public.agents(organization_id,name,template,instructions,status,tool_limit)
 values(p_organization_id,btrim(p_name),p_template,p_instructions,p_status,p_tool_limit) returning * into result;
 return result;
end $$;
create or replace function public.create_agents_batch(p_organization_id uuid,p_names jsonb,p_request_key text)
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
  employee := public.create_agent(org.id,item#>>'{}','Supervisor','Assist with authorized workspace tasks. Require review before external writes.','paused',8);
  result := result || jsonb_build_array(to_jsonb(employee));
 end loop;
 insert into public.employee_creation_requests values(org.id,auth.uid(),p_request_key,p_names,result,now());
 return result;
end $$;
commit;
