begin;
alter table public.provider_cost_events add column if not exists plan_id text;
create function public.ai_billing_finances() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_agg(jsonb_build_object('plan',p.id,'subscribers',(select count(*) from public.subscriptions s where s.plan_id=p.id and s.status='active'),
 'costs',coalesce((select jsonb_agg(jsonb_build_object('category',c.category,'cost_usd',c.cost_usd,'cost_status',c.cost_status)) from public.provider_cost_events c join public.subscriptions s on s.organization_id=c.organization_id where coalesce(c.plan_id,s.plan_id)=p.id and c.created_at>=date_trunc('month',now())),'[]'::jsonb),
 'failures',(select count(*) from public.ai_jobs j join public.subscriptions s on s.organization_id=j.organization_id where s.plan_id=p.id and j.created_at>=date_trunc('month',now()) and j.status in ('blocked','uncertain')),
 'retries',(select coalesce(sum(j.attempts),0) from public.ai_jobs j join public.subscriptions s on s.organization_id=j.organization_id where s.plan_id=p.id and j.created_at>=date_trunc('month',now())),
 'outliers',coalesce((select jsonb_agg(t) from (select l.organization_id,sum(l.quantity) as quantity from public.usage_ledger l join public.subscriptions s on s.organization_id=l.organization_id where s.plan_id=p.id and l.meter='work_credits' and l.created_at>=date_trunc('month',now()) group by l.organization_id order by sum(l.quantity) desc limit 10)t),'[]'::jsonb)))
 from public.billing_plan_catalog p where p.id<>'trial';
$$;
create function public.ai_usage_snapshot(p_org uuid,p_period date) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(t),'[]'::jsonb) from (
 select meters.kind,coalesce((select sum(l.quantity) from public.usage_ledger l where l.organization_id=p_org and l.period_start=p_period and l.meter=meters.kind),0) amount,
 coalesce((select sum(r.quantity) from public.usage_reservations r where r.organization_id=p_org and r.period_start=p_period and r.meter=meters.kind and r.settled_at is null),0) reserved
 from (values('chat_messages'),('workflow_runs'),('work_credits')) meters(kind))t;
$$;
revoke all on function public.ai_billing_finances(),public.ai_usage_snapshot(uuid,date) from public,anon,authenticated;
grant execute on function public.ai_billing_finances(),public.ai_usage_snapshot(uuid,date) to service_role;
commit;
