begin;
alter table public.provider_cost_events add column if not exists plan_id text;
alter table public.provider_cost_events add column evidence_reference text;
create function public.ai_cost_plan_snapshot() returns trigger language plpgsql security definer set search_path='' as $$
begin
 select coalesce(plan_id,case when status='trialing' then 'trial' end) into new.plan_id from public.subscriptions where organization_id=new.organization_id;
 return new;
end $$;
create trigger billing_cost_plan before insert on public.provider_cost_events for each row execute function public.ai_cost_plan_snapshot();
revoke all on function public.ai_cost_plan_snapshot() from public,anon,authenticated;
commit;
