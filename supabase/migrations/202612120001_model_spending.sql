begin;
alter table public.provider_cost_events
  add column task_id text,
  add column upstream_provider text,
  add column cached_tokens bigint not null default 0,
  add column reasoning_tokens bigint not null default 0,
  add column escalated boolean not null default false;

create table public.model_spending (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id),
  period_start date not null,
  task text not null,
  reserved_usd numeric not null check(reserved_usd>=0),
  actual_usd numeric check(actual_usd>=0),
  created_at timestamptz not null default now()
);
create index model_spending_period on public.model_spending(organization_id,period_start);
alter table public.model_spending enable row level security;
revoke all on public.model_spending from anon,authenticated;
grant select on public.model_spending to service_role;
create function public.ai_reserve_model_spend(p_id uuid,p_org uuid,p_period date,p_budget numeric,p_bound numeric,p_task text)
returns void language plpgsql security definer set search_path='' as $$
declare spent numeric;
begin
  if p_budget is null or p_budget < 0 or p_bound is null or p_bound <= 0 then raise exception 'Invalid model budget'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text,0));
  select coalesce(sum(coalesce(actual_usd,reserved_usd)),0) into spent from public.model_spending
    where organization_id=p_org and period_start=p_period;
  select spent+coalesce(sum(cost_usd),0) into spent from public.provider_cost_events
    where organization_id=p_org and created_at>=p_period and provider<>'openrouter';
  if spent+p_bound>p_budget then raise exception 'MODEL_COST_LIMIT'; end if;
  insert into public.model_spending(id,organization_id,period_start,task,reserved_usd) values(p_id,p_org,p_period,p_task,p_bound);
end $$;
create function public.ai_settle_model_spend(p_id uuid,p_cost numeric)
returns void language plpgsql security definer set search_path='' as $$
begin
  update public.model_spending set actual_usd=p_cost where id=p_id and p_cost>=0 and (actual_usd is null or actual_usd=p_cost);
  if not found then raise exception 'Invalid model settlement'; end if;
end $$;
revoke all on function public.ai_reserve_model_spend(uuid,uuid,date,numeric,numeric,text),public.ai_settle_model_spend(uuid,numeric) from public,anon,authenticated;
grant execute on function public.ai_reserve_model_spend(uuid,uuid,date,numeric,numeric,text),public.ai_settle_model_spend(uuid,numeric) to service_role;
-- Join only aggregates to avoid multiplying costs by the number of receipts.
create view public.ai_job_execution_metrics with (security_invoker=true) as
select j.organization_id,j.id,j.parent_id,j.status,j.runtime_ms,j.tool_calls,
  coalesce(m.requests,0) as recorded_model_responses,
  coalesce(b.attempts,0) as openrouter_attempts,
  coalesce(b.unsettled,0) as unreconciled_attempts,
  coalesce(m.escalations,0) as escalations,m.tokens_in,m.tokens_out,m.model_cost_usd,
  coalesce(s.confirmed_operations,0) as confirmed_operations,
  coalesce(s.failed_operations,0) as failed_operations
from public.ai_jobs j
left join (select organization_id,task_id,count(*) as requests,count(*) filter(where escalated) as escalations,
  sum(tokens_in) as tokens_in,sum(tokens_out) as tokens_out,
  case when count(cost_usd)=count(*) then sum(cost_usd) end as model_cost_usd
  from public.provider_cost_events where category='ai' group by organization_id,task_id) m
  on m.organization_id=j.organization_id and m.task_id=j.id::text
left join (select organization_id,task,count(*) as attempts,count(*) filter(where actual_usd is null) as unsettled
  from public.model_spending group by organization_id,task) b on b.organization_id=j.organization_id and b.task=j.id::text
left join (select job_id,count(*) filter(where action is not null and status='completed' and output->>'successful'='true') as confirmed_operations,
  count(*) filter(where status='failed') as failed_operations from public.ai_job_steps group by job_id) s on s.job_id=j.id;
revoke all on public.ai_job_execution_metrics from public,anon,authenticated;
grant select on public.ai_job_execution_metrics to service_role;
commit;

