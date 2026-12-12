begin;
create table public.rt_spend_attempts (
  org_id uuid not null references public.organizations(id), id uuid primary key default gen_random_uuid(),
  run_id uuid not null, node_id text not null, operation text not null, ordinal int not null check(ordinal>0),
  request_hash text not null, dispatch_hash text not null, kind text not null check(kind in ('model','tool')),
  state text not null default 'reserved' check(state in ('reserved','dispatched','observed','released')),
  policy_version int not null, pricing_version text not null, period_start date not null, plan_id text not null,
  requested_model text, endpoint text not null, tier text, upper_micros bigint not null check(upper_micros>=0),
  estimated_tool_micros bigint check(estimated_tool_micros>=0), actual_micros bigint check(actual_micros>=0), credit_policy jsonb not null, reserved_credits bigint not null,
  external_action boolean not null, outcome jsonb, created_at timestamptz not null default now(),
  unique(org_id,id), unique(org_id,run_id,node_id,operation,ordinal),
  foreign key(org_id,run_id,node_id) references public.rt_steps(org_id,run_id,node_id),
  foreign key(org_id,policy_version) references public.rt_routing_policy(org_id,version)
);
create index rt_spend_period on public.rt_spend_attempts(org_id,period_start);
alter table public.rt_spend_attempts enable row level security;
revoke all on public.rt_spend_attempts from public,anon,authenticated,service_role;
grant select,insert,update on public.rt_spend_attempts to rt_worker;
create policy rt_worker_member on public.rt_spend_attempts to rt_worker using(public.is_org_member(org_id)) with check(public.is_org_member(org_id));

-- A terminal run cannot dispatch a reserved attempt. Release its work credits in the same commit.
create function public.rt_release_unused() returns trigger language plpgsql security invoker set search_path='' as $$
declare a uuid;
begin
  if new.status in ('completed','partial','failed','cancelled') then
    for a in update public.rt_spend_attempts set state='released',actual_micros=0 where org_id=new.org_id and run_id=new.id and state='reserved' returning id loop
      perform public.rt_credit(new.org_id,a,0);
    end loop;
  end if;
  return null;
end $$;
create trigger rt_unused after update of status on public.rt_runs for each row execute function public.rt_release_unused();
create trigger rt_policy_versions before update or delete on public.rt_routing_policy for each row execute function public.rt_reject_mutation();
alter table public.rt_usage_ledger
  alter column cost_micros drop not null, alter column credits drop not null,
  alter column tokens drop not null, alter column cached_tokens drop not null,
  add column attempt_id uuid, add column event_kind text not null default 'legacy' check(event_kind in ('legacy','dispatch','observation','reconciliation')),
  add column requested_model text, add column provider text, add column execution_id text,
  add column input_tokens bigint, add column output_tokens bigint, add column cache_write_tokens bigint, add column reasoning_tokens bigint,
  add column cost_provenance text check(cost_provenance in ('reported','estimated','unknown','unbilled')),
  add column purchase_fee_micros bigint, add column pricing_version text, add column period_start date, add column plan_id text,
  add unique(org_id,attempt_id,event_kind),
  add foreign key(org_id,attempt_id) references public.rt_spend_attempts(org_id,id);
-- These tenant-checked bridges reuse billing's idempotency keys, period resolution and credit ledger.
create function public.rt_period(p_org uuid) returns date language sql stable security definer set search_path='' as $$
  select public.ai_billing_period_start(p_org) where public.is_org_member(p_org)
$$;
create function public.rt_credit(p_org uuid,p_attempt uuid,p_actual bigint) returns void language plpgsql security definer set search_path='' as $$
declare a public.rt_spend_attempts; rid uuid; uid uuid;
begin
  if not public.is_org_member(p_org) then raise exception 'Workspace access denied'; end if;
  select * into strict a from public.rt_spend_attempts where org_id=p_org and id=p_attempt;
  if p_actual is null then
    select coalesce(user_id,auth.uid()) into strict uid from public.rt_runs where org_id=p_org and id=a.run_id;
    insert into public.billing_credit_policies(id,definition) values(a.credit_policy->>'id',a.credit_policy->'definition') on conflict(id) do nothing;
    perform public.ai_reserve_allowance(p_org,uid,'work_credits','runtime/'||a.id,a.reserved_credits,
      (public.ai_current_plan(p_org)).work_credits::bigint,a.period_start,a.credit_policy->>'id',false);
  else
    select id into strict rid from public.usage_reservations where organization_id=p_org and meter='work_credits'
      and period_start=a.period_start and idempotency_key='runtime/'||a.id;
    perform public.ai_settle_allowance(rid,p_actual);
  end if;
end $$;
revoke all on function public.rt_period(uuid),public.rt_credit(uuid,uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function public.rt_period(uuid),public.rt_credit(uuid,uuid,bigint) to rt_worker;
commit;
