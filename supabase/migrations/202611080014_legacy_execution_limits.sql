begin;
create table public.billing_legacy_resources(organization_id uuid not null references public.organizations(id),resource_key text not null,kind text not null check(kind in ('scheduled_workflows','triggers')),active boolean not null,created_at timestamptz not null default now(),primary key(organization_id,resource_key,kind));
create table public.billing_execution_leases(organization_id uuid not null references public.organizations(id),run_key text primary key,token uuid not null,expires_at timestamptz not null);
alter table public.billing_legacy_resources enable row level security;
alter table public.billing_execution_leases enable row level security;
revoke all on public.billing_legacy_resources,public.billing_execution_leases from anon,authenticated;
grant all on public.billing_legacy_resources,public.billing_execution_leases to service_role;
create function public.ai_set_legacy_resource(p_org uuid,p_key text,p_kind text,p_active boolean) returns void language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog;n bigint;lim bigint;
begin
 perform 1 from public.organizations where id=p_org for update;
 if p_kind not in ('scheduled_workflows','triggers') then raise exception 'Invalid resource kind'; end if;
 if p_active then
  p:=public.ai_current_plan(p_org);
  lim:=case when p_kind='scheduled_workflows' then p.scheduled_workflows else p.triggers end;
  select count(*) into n from public.billing_legacy_resources where organization_id=p_org and kind=p_kind and active and resource_key<>p_key;
  n:=n+(select count(*) from public.ai_jobs where organization_id=p_org and status not in ('paused','cancelled') and case when p_kind='scheduled_workflows' then schedule is not null else event_instance is not null end);
  if n>=lim then raise exception 'Active resource limit reached. Pause another resource or upgrade in Billing & usage.'; end if;
 end if;
 insert into public.billing_legacy_resources values(p_org,p_key,p_kind,p_active,now()) on conflict(organization_id,resource_key,kind) do update set active=p_active;
end $$;
create function public.ai_claim_legacy_execution(p_org uuid,p_key text) returns uuid language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog;n bigint;t uuid:=gen_random_uuid();
begin
 perform 1 from public.organizations where id=p_org for update;
 p:=public.ai_current_plan(p_org);
 delete from public.billing_execution_leases where organization_id=p_org and expires_at<=now();
 select count(*) into n from public.billing_execution_leases where organization_id=p_org;
 n:=n+(select count(*) from public.ai_jobs where organization_id=p_org and status='running');
 if n>=p.concurrent_jobs then raise exception 'Concurrent job limit reached'; end if;
 insert into public.billing_execution_leases values(p_org,p_key,t,now()+interval '2 minutes');
 return t;
end $$;
create function public.ai_release_legacy_execution(p_key text,p_token uuid) returns void language sql security definer set search_path='' as $$
 delete from public.billing_execution_leases where run_key=p_key and token=p_token;
$$;
revoke all on function public.ai_set_legacy_resource(uuid,text,text,boolean),public.ai_claim_legacy_execution(uuid,text),public.ai_release_legacy_execution(text,uuid) from public,anon,authenticated;
grant execute on function public.ai_set_legacy_resource(uuid,text,text,boolean),public.ai_claim_legacy_execution(uuid,text),public.ai_release_legacy_execution(text,uuid) to service_role;
commit;
