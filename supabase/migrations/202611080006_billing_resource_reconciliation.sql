begin;
-- One durable workspace-wide connection slot per application, including OAuth in progress.
create table public.billing_app_slots(organization_id uuid not null references public.organizations(id),slug text not null,created_at timestamptz not null default now(),primary key(organization_id,slug));
alter table public.billing_app_slots enable row level security;
revoke all on public.billing_app_slots from anon,authenticated;
grant select,insert,delete on public.billing_app_slots to service_role;
create function public.ai_reserve_app_slot(p_org uuid,p_slug text,p_connected text[]) returns void language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog; n bigint;
begin
 perform 1 from public.organizations where id=p_org for update;
 p:=public.ai_current_plan(p_org);
 if length(p_slug) not between 1 and 100 then raise exception 'Invalid application'; end if;
 insert into public.billing_app_slots(organization_id,slug) select p_org,unnest(p_connected) on conflict do nothing;
 if exists(select 1 from public.billing_app_slots where organization_id=p_org and slug=p_slug) then return; end if;
 select count(*) into n from public.billing_app_slots where organization_id=p_org;
 if p.applications is not null and n>=p.applications then raise exception 'Connected application limit reached. Disconnect an app or upgrade in Billing & usage.'; end if;
 insert into public.billing_app_slots values(p_org,p_slug,now());
end $$;
-- Predictable downgrade: oldest active employees remain; excess records are paused, never deleted.
create function public.ai_reconcile_plan_resources() returns trigger language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog;
begin
 if new.status<>'active' or new.plan_id is null then return new; end if;
 select * into p from public.billing_plan_catalog where id=new.plan_id;
 if p.id is null then return new; end if;
 update public.agents set status='paused' where id in (select id from public.agents where organization_id=new.organization_id and deleted_at is null and status='active' order by created_at,id offset p.employees);
 update public.ai_jobs set status='paused',error='Subscription limit changed. Review eligible active resources in Billing & usage.' where id in (
 select id from public.ai_jobs where organization_id=new.organization_id and schedule is not null and status not in ('paused','cancelled') order by created_at,id offset p.scheduled_workflows);
 update public.ai_jobs set status='paused',error='App trigger limit changed. Review eligible active resources in Billing & usage.' where id in (
 select id from public.ai_jobs where organization_id=new.organization_id and event_instance is not null and status not in ('paused','cancelled') order by created_at,id offset p.triggers);
 return new;
end $$;
create trigger billing_reconcile after update of plan_id,status on public.subscriptions for each row when (new.plan_id is distinct from old.plan_id or new.status is distinct from old.status) execute function public.ai_reconcile_plan_resources();
-- Scheduled and app-event children consume exactly one logical saved execution,
-- in the transaction that inserts the child. Ordinary ad hoc chat jobs do not.
create function public.ai_meter_scheduled_job() returns trigger language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog;s public.subscriptions;period date;r uuid;
begin
 if new.parent_id is null and new.status<>'queued' then return new; end if;
 p:=public.ai_current_plan(new.organization_id);
 select * into s from public.subscriptions where organization_id=new.organization_id;
 period:=case when p.id='trial' then s.trial_started_at::date else s.period_start::date end;
 r:=public.ai_reserve_allowance(new.organization_id,new.user_id,'workflow_runs','job:'||new.id::text,1,p.workflow_runs,period,'2026-11-08-v2');
 perform public.ai_settle_allowance(r,1);
 return new;
end $$;
create trigger billing_scheduled_run after insert on public.ai_jobs for each row execute function public.ai_meter_scheduled_job();
revoke all on function public.ai_reserve_app_slot(uuid,text,text[]),public.ai_reconcile_plan_resources(),public.ai_meter_scheduled_job() from public,anon,authenticated;
grant execute on function public.ai_reserve_app_slot(uuid,text,text[]) to service_role;
commit;
