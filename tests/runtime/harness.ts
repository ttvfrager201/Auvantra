import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import type { TestContext } from "node:test";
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
  create table public.organizations(id uuid primary key, concurrent_jobs int not null default 1);
  create table public.organization_members(organization_id uuid, user_id uuid, primary key(organization_id,user_id));
  create table public.agents(organization_id uuid,id uuid,unique(organization_id,id));
  create table public.chat_conversations(organization_id uuid,id uuid primary key);
  create table public.chat_messages(conversation_id uuid,id uuid primary key);
  create function public.is_org_member(org uuid) returns boolean language sql stable security definer set search_path='' as $$
    select exists(select 1 from public.organization_members where organization_id=org and user_id=auth.uid())
  $$;
  create function public.ai_current_plan(org uuid) returns public.organizations language sql stable security definer as $$
    select * from public.organizations where id=org
  $$;
`;
export async function harness(t: TestContext) {
  const lite = new PGlite();
  t.after(() => lite.close());
  await lite.exec(foundation);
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
  const db = pgliteDb(lite);
  await db.query("insert into public.organizations values ($1,1),($2,1)", [
    orgA,
    orgB,
  ]);
  await db.query(
    "insert into public.organization_members values ($1,$2),($3,$4)",
    [orgA, userA, orgB, userB],
  );
  await subject(db, userA);
  return db;
}

export async function subject(tx: Queries, user: string) {
  await tx.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
}
