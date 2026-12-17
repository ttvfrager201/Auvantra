import { fakePolicy, fakeBudgets } from "./fixtures/gateway";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

import { pgliteDb } from "../../src/lib/runtime/db";
import type { Queries } from "../../src/lib/runtime/db";

export const migration = new URL(
  "../../supabase/migrations/202612120003_runtime_v2.sql",
  import.meta.url,
);
export const orgA = "aaaaaaaa-0000-4000-8000-000000000001";
export const orgB = "bbbbbbbb-0000-4000-8000-000000000002";
export const userA = "aaaaaaaa-0000-4000-8000-000000000003";
export const userB = "bbbbbbbb-0000-4000-8000-000000000004";

// Only pre-existing Supabase dependencies are stubbed. Every rt_* object and
// every worker query comes from the migration or the production store.
export const foundation = `
  create role authenticated; create role anon; create role service_role;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
  $$;
  create table public.organizations(id uuid primary key, concurrent_jobs int not null default 1, plan_id text not null default 'starter');
  create table public.organization_members(organization_id uuid, user_id uuid, primary key(organization_id,user_id));
  create table public.agents(organization_id uuid,id uuid,unique(organization_id,id));
  create table public.chat_conversations(organization_id uuid,id uuid primary key,user_id uuid,agent_id uuid,title text,pending_request uuid,lease_until timestamptz,updated_at timestamptz);
  alter table public.chat_conversations enable row level security;
  create table public.chat_messages(conversation_id uuid references public.chat_conversations(id) on delete cascade,id uuid primary key default gen_random_uuid(),request_id uuid,role text,content text,created_at timestamptz default now(),unique(conversation_id,request_id,role));
  alter table public.chat_messages enable row level security;
  create function public.is_org_member(org uuid) returns boolean language sql stable security definer set search_path='' as $$
    select exists(select 1 from public.organization_members where organization_id=org and user_id=auth.uid())
  $$;
  create function public.ai_current_plan(org uuid) returns table (id text,concurrent_jobs int,work_credits int,chat_messages int,workflow_runs int) language sql stable security definer as $$
    select o.plan_id, o.concurrent_jobs,10000,1000,1000 from public.organizations o where o.id=org
  $$;
  create function public.ai_billing_period_start(org uuid) returns date language sql stable as $$ select date_trunc('month',now())::date $$;
  create table public.billing_credit_policies(id text primary key,definition jsonb);
  create table public.usage_ledger(organization_id uuid,user_id uuid,meter text,quantity bigint,period_start date,idempotency_key text,policy_version text,reference_id text);
  create table public.credit_balances(organization_id uuid primary key,period_start date,available bigint,reserved bigint,consumed bigint,allowance bigint,updated_at timestamptz);
  create table auth.users(id uuid primary key);
`;
export async function harness(
  t: { after: (cleanup: () => Promise<void>) => void },
  directory?: string,
) {
  const lite = new PGlite(directory);
  t.after(() => lite.close());
  await lite.exec(foundation);
  const billing = await readFile(
    new URL(
      "../../supabase/migrations/202611080002_billing_reservations.sql",
      import.meta.url,
    ),
    "utf8",
  );
  await lite.exec(
    billing.slice(
      billing.indexOf("create table public.usage_reservations"),
      billing.indexOf("alter table public.usage_reservations"),
    ),
  );
  await lite.exec(
    billing.slice(
      billing.indexOf("create function public.ai_reserve_allowance"),
      billing.indexOf("revoke all on function public.ai_reserve_allowance"),
    ),
  );
  await lite.exec(await readFile(migration, "utf8"));
  await lite.exec(
    await readFile(
      new URL(
        "../../supabase/migrations/202612120004_runtime_v2_executor.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await lite.exec(
    await readFile(
      new URL(
        "../../supabase/migrations/202612120005_runtime_v2_gateway.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await lite.exec(
    await readFile(
      new URL(
        "../../supabase/migrations/202612120006_runtime_v2_chat.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await lite.exec(
    "create function public.ai_set_workflow_resources(uuid,text,text,boolean,jsonb) returns void language sql as 'select'",
  );
  await lite.exec(
    await readFile(
      new URL(
        "../../supabase/migrations/202612120007_runtime_v2_automations.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await lite.exec(
    await readFile(
      new URL(
        "../../supabase/migrations/202612120008_runtime_v2_rollout.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await lite.exec(
    await readFile(
      new URL(
        "../../supabase/migrations/202612140001_runtime_v2_reliability.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await lite.exec(
    await readFile(
      new URL(
        "../../supabase/migrations/202612160001_runtime_v2_latency.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await lite.exec(
    await readFile(
      new URL(
        "../../supabase/migrations/20261216235733_runtime_v2_worker_recovery_context.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const db = pgliteDb(lite);
  await db.query("insert into auth.users values($1),($2)", [userA, userB]);
  await db.query("insert into public.organizations values ($1,1),($2,1)", [
    orgA,
    orgB,
  ]);
  await db.query(
    "insert into public.organization_members values ($1,$2),($3,$4)",
    [orgA, userA, orgB, userB],
  );
  for (const org of [orgA, orgB])
    await db.query(
      "insert into public.rt_routing_policy(org_id,version,policy,budgets) values($1,1,$2,$3)",
      [org, JSON.stringify(fakePolicy), JSON.stringify(fakeBudgets)],
    );
  await subject(db, userA);
  return db;
}

export async function subject(tx: Queries, user: string) {
  await tx.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
}
