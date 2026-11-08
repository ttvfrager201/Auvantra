begin;
create table public.billing_credit_policies(id text primary key,definition jsonb not null,created_at timestamptz not null default now());
alter table public.billing_credit_policies enable row level security;
revoke all on public.billing_credit_policies from anon,authenticated;
grant select,insert on public.billing_credit_policies to service_role;
create trigger billing_policy_immutable before update or delete on public.billing_credit_policies for each row execute function public.ai_immutable_billing_record();
commit;
