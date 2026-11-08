begin;
alter table public.subscriptions add column if not exists trial_started_at timestamptz;
alter table public.subscriptions add column if not exists trial_end timestamptz;
alter table public.subscriptions add column if not exists cancel_at_period_end boolean not null default false;
alter table public.subscriptions add column if not exists canceled_at timestamptz;
alter table public.subscriptions add column if not exists synchronized_at timestamptz;
create table if not exists public.usage_ledger (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id), user_id uuid references auth.users(id),
 meter text not null check(meter in ('chat_messages','workflow_runs','work_credits','model_tokens','tool_calls')),
 quantity bigint not null check(quantity>0), period_start date not null, idempotency_key text not null,
 policy_version text not null default '2026-11-08-v1', cost_usd numeric(14,8), cost_status text not null default 'unknown' check(cost_status in ('unknown','estimated','verified')),
 reference_id text, created_at timestamptz not null default now(), unique(organization_id,meter,period_start,idempotency_key)
);
create index if not exists usage_ledger_period_idx on public.usage_ledger(organization_id,period_start,meter);
create or replace function public.deny_usage_ledger_mutation() returns trigger language plpgsql set search_path='' as $$ begin raise exception 'Usage ledger is append-only; use adjustment records'; end; $$;
drop trigger if exists usage_ledger_append_only on public.usage_ledger;
create trigger usage_ledger_append_only before update or delete on public.usage_ledger for each row execute function public.deny_usage_ledger_mutation();
revoke all on function public.deny_usage_ledger_mutation() from public,anon,authenticated;
alter table public.usage_ledger enable row level security;
create policy usage_ledger_member_read on public.usage_ledger for select to authenticated using(public.is_org_member(organization_id));
revoke insert,update,delete on public.usage_ledger from authenticated,anon;
grant select on public.usage_ledger to authenticated;
grant select,insert,update,delete on public.usage_ledger to service_role;
create table if not exists public.credit_balances (
 organization_id uuid primary key references public.organizations(id), period_start date not null,
 available bigint not null default 0 check(available>=0), reserved bigint not null default 0 check(reserved>=0), consumed bigint not null default 0 check(consumed>=0), updated_at timestamptz not null default now()
);
alter table public.credit_balances enable row level security;
create policy credit_balances_member_read on public.credit_balances for select to authenticated using(public.is_org_member(organization_id));
revoke insert,update,delete on public.credit_balances from authenticated,anon;
grant select on public.credit_balances to authenticated;
grant select,insert,update,delete on public.credit_balances to service_role;
create table if not exists public.billing_invoices (
 id text primary key, organization_id uuid not null references public.organizations(id), stripe_customer_id text not null,
 status text not null, currency text not null, amount_paid bigint not null default 0, hosted_invoice_url text, invoice_pdf text,
 period_start timestamptz, period_end timestamptz, created_at timestamptz not null default now()
);
alter table public.billing_invoices enable row level security;
create policy billing_invoices_member_read on public.billing_invoices for select to authenticated using(public.is_org_member(organization_id));
revoke insert,update,delete on public.billing_invoices from authenticated,anon;
grant select on public.billing_invoices to authenticated;
grant select,insert,update,delete on public.billing_invoices to service_role;
create or replace function public.ai_meter_usage(p_org uuid,p_user uuid,p_meter text,p_quantity bigint,p_period date,p_key text,p_limit bigint,p_policy text default '2026-11-08-v1')
returns bigint language plpgsql security definer set search_path='' as $$
declare used bigint;
begin
 if p_meter not in ('chat_messages','workflow_runs','work_credits','model_tokens','tool_calls') or p_quantity<=0 or p_limit<0 or length(p_key)<1 or length(p_key)>256 then raise exception 'Invalid usage reservation'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||':'||p_meter||':'||p_period::text,0));
 select coalesce(sum(quantity),0) into used from public.usage_ledger where organization_id=p_org and meter=p_meter and period_start=p_period;
 if exists(select 1 from public.usage_ledger where organization_id=p_org and meter=p_meter and period_start=p_period and idempotency_key=p_key) then return used; end if;
 if used+p_quantity>p_limit then raise exception 'USAGE_LIMIT_REACHED'; end if;
 insert into public.usage_ledger(organization_id,user_id,meter,quantity,period_start,idempotency_key,policy_version)
 values(p_org,p_user,p_meter,p_quantity,p_period,p_key,p_policy);
 return used+p_quantity;
end $$;
revoke all on function public.ai_meter_usage(uuid,uuid,text,bigint,date,text,bigint,text) from public,anon,authenticated;
grant execute on function public.ai_meter_usage(uuid,uuid,text,bigint,date,text,bigint,text) to service_role;
create or replace function public.ai_start_workspace_trial() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.subscriptions(organization_id,status,trial_started_at,trial_end,period_end)
 values(new.id,'trialing',now(),now()+interval '7 days',now()+interval '7 days') on conflict(organization_id) do nothing;
 return new;
end $$;
drop trigger if exists organization_trial_init on public.organizations;
create trigger organization_trial_init after insert on public.organizations for each row execute function public.ai_start_workspace_trial();
insert into public.subscriptions(organization_id,status,trial_started_at,trial_end,period_end)
select id,'trialing',now(),now()+interval '7 days',now()+interval '7 days' from public.organizations on conflict(organization_id) do nothing;
revoke all on function public.ai_start_workspace_trial() from public,anon,authenticated;
commit;
