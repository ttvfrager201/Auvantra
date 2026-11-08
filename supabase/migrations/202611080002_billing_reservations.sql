begin;
alter table public.subscriptions add column if not exists period_start timestamptz;
alter table public.credit_balances add column if not exists allowance bigint not null default 0;
alter table public.subscriptions add column if not exists plan_id text check(plan_id in ('trial','starter','pro','business'));
create table public.usage_reservations (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
 user_id uuid references auth.users(id), meter text not null check(meter in ('chat_messages','workflow_runs','work_credits')),
 period_start date not null, idempotency_key text not null, quantity bigint not null check(quantity>0),
 actual bigint check(actual>=0), policy_version text not null, created_at timestamptz not null default now(), settled_at timestamptz,
 unique(organization_id,meter,period_start,idempotency_key)
);
alter table public.usage_reservations enable row level security;
create policy reservation_read on public.usage_reservations for select to authenticated using(public.is_org_member(organization_id));
revoke all on public.usage_reservations from anon,authenticated;
grant select on public.usage_reservations to authenticated;
grant all on public.usage_reservations to service_role;
create function public.ai_reserve_allowance(p_org uuid,p_user uuid,p_meter text,p_key text,p_quantity bigint,p_limit bigint,p_period date,p_policy text,p_allow_partial boolean default false)
returns uuid language plpgsql security definer set search_path='' as $$
declare r public.usage_reservations; used bigint; held bigint;
begin
 if p_quantity<=0 or p_limit<0 or length(p_key) not between 1 and 256 then raise exception 'Invalid reservation'; end if;
 if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_user) then raise exception 'Workspace access denied'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||':'||p_meter||':'||p_period::text,0));
 select * into r from public.usage_reservations where organization_id=p_org and meter=p_meter and period_start=p_period and idempotency_key=p_key;
 if found and (r.meter<>'chat_messages' or r.actual is distinct from 0) then return r.id; end if;
 select coalesce(sum(quantity),0) into used from public.usage_ledger where organization_id=p_org and meter=p_meter and period_start=p_period;
 select coalesce(sum(quantity),0) into held from public.usage_reservations where organization_id=p_org and meter=p_meter and period_start=p_period and settled_at is null;
 if used+held>=p_limit or (not p_allow_partial and used+held+p_quantity>p_limit) then raise exception 'USAGE_LIMIT_REACHED'; end if;
 p_quantity:=least(p_quantity,p_limit-used-held);
 if p_meter='work_credits' then
  insert into public.credit_balances(organization_id,period_start,available,reserved,consumed,allowance)
  values(p_org,p_period,greatest(0,p_limit-used-held),held,used,p_limit)
  on conflict(organization_id) do update set period_start=excluded.period_start,allowance=p_limit,
  available=excluded.available,reserved=excluded.reserved,consumed=excluded.consumed,updated_at=now();
 end if;
 if r.id is not null then
  update public.usage_reservations set actual=null,settled_at=null,quantity=p_quantity where id=r.id;
  return r.id;
 end if;
 insert into public.usage_reservations(organization_id,user_id,meter,period_start,idempotency_key,quantity,policy_version)
 values(p_org,p_user,p_meter,p_period,p_key,p_quantity,p_policy) returning id into r.id;
 return r.id;
end $$;
create function public.ai_settle_allowance(p_id uuid,p_actual bigint)
returns void language plpgsql security definer set search_path='' as $$
declare r public.usage_reservations;
begin
 -- Same lock order as reserve; reservations are durable and never expire while a worker might execute.
 select * into r from public.usage_reservations where id=p_id;
 if not found then raise exception 'Reservation not found'; end if;
 perform pg_advisory_xact_lock(hashtextextended(r.organization_id::text||':'||r.meter||':'||r.period_start::text,0));
 select * into r from public.usage_reservations where id=p_id for update;
 if r.settled_at is not null then
  if r.actual<>p_actual then raise exception 'Settlement conflict'; end if;
  return;
 end if;
 if p_actual<0 then raise exception 'Invalid actual usage'; end if;
 if p_actual>r.quantity then raise warning 'Observed usage exceeded reservation %',r.id; end if;
 if p_actual>0 then
  insert into public.usage_ledger(organization_id,user_id,meter,quantity,period_start,idempotency_key,policy_version,reference_id)
  values(r.organization_id,r.user_id,r.meter,p_actual,r.period_start,r.idempotency_key,r.policy_version,r.id::text);
 end if;
 update public.usage_reservations set actual=p_actual,settled_at=now() where id=p_id;
end $$;
revoke all on function public.ai_reserve_allowance(uuid,uuid,text,text,bigint,bigint,date,text,boolean),public.ai_settle_allowance(uuid,bigint) from public,anon,authenticated;
grant execute on function public.ai_reserve_allowance(uuid,uuid,text,text,bigint,bigint,date,text,boolean),public.ai_settle_allowance(uuid,bigint) to service_role;
-- Immutable cost observations; unknown is never treated as a verified zero.
create table public.provider_cost_events (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id),
 event_key text not null,category text not null check(category in ('ai','integration','stripe','infrastructure')),
 provider text not null,model text,tokens_in bigint,tokens_out bigint,quantity bigint,
 cost_usd numeric(16,8) check(cost_usd>=0),cost_status text not null check(cost_status in ('unknown','estimated','verified')),
 policy_version text not null,created_at timestamptz not null default now(),unique(organization_id,event_key),
 check((cost_status='unknown' and cost_usd is null) or (cost_status<>'unknown' and cost_usd is not null))
);
alter table public.provider_cost_events enable row level security;
revoke all on public.provider_cost_events from anon,authenticated;
grant select,insert on public.provider_cost_events to service_role;
-- Eligibility survives workspace removal and account deletion. No raw email stored.
create table public.trial_claims(identity_hash text primary key, claimed_at timestamptz not null default now());
alter table public.trial_claims enable row level security;
revoke all on public.trial_claims from anon,authenticated;
create or replace function public.ai_start_workspace_trial() returns trigger language plpgsql security definer set search_path='' as $$
declare identity_key text; eligible boolean;
begin
 select md5(lower(btrim(email))) into identity_key from auth.users where id=new.owner_id and email_confirmed_at is not null;
 if identity_key is not null then
  insert into public.trial_claims(identity_hash) values(identity_key) on conflict do nothing;
  eligible:=found;
 end if;
 insert into public.subscriptions(organization_id,status,plan_id,trial_started_at,trial_end,period_start,period_end)
 values(new.id,case when coalesce(eligible,false) then 'trialing' else 'trial_ineligible' end,'trial',now(),case when eligible then now()+interval '7 days' else now() end,now(),case when eligible then now()+interval '7 days' else now() end)
 on conflict(organization_id) do nothing;
 return new;
end $$;
commit;
