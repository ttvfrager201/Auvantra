import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool, type PoolClient } from "pg";
import { pgDb, type Queries } from "../../../src/lib/runtime/db";
import { claim, createRun } from "../../../src/lib/runtime/store";

function localPool() {
  const raw = process.env.RUNTIME_SUPABASE_URL;
  if (!raw)
    throw new Error(
      "RUNTIME_SUPABASE_URL must identify a migrated local Supabase database",
    );
  const url = new URL(raw);
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.search
  ) {
    throw new Error(
      "Integration tests require a loopback PostgreSQL URL without connection overrides",
    );
  }
  return new Pool({ connectionString: raw, connectionTimeoutMillis: 3000 });
}
function queries(client: PoolClient): Queries {
  return {
    async query(sql, params) {
      return (await client.query(sql, params)).rows;
    },
  };
}
async function identity(client: PoolClient, user: string) {
  await client.query(
    "select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",
    [user, JSON.stringify({ sub: user, role: "authenticated" })],
  );
}
async function seedOrg(client: PoolClient) {
  const org = randomUUID();
  const user = randomUUID();
  await client.query("insert into auth.users(id) values ($1)", [user]);
  await client.query(
    "insert into public.organizations(id,name,owner_id) values ($1,'Runtime test',$2)",
    [org, user],
  );
  await client.query(
    "insert into public.organization_members(organization_id,user_id,role) values ($1,$2,'owner')",
    [org, user],
  );
  return { org, user };
}

test("A9: authenticated and worker roles isolate real tenant rows, including memory and workflows", async () => {
  const pool = localPool();
  const client = await pool.connect();
  try {
    await client.query("begin");
    const a = await seedOrg(client);
    const b = await seedOrg(client);
    for (const { org } of [a, b]) {
      const values = [org, randomUUID()];
      await client.query(
        "insert into public.rt_runs(org_id,id,kind,request_key) values ($1,$2,'task','test')",
        values,
      );
      await client.query(
        "insert into public.rt_steps(org_id,run_id,node_id,kind) values ($1,$2,'n','call')",
        values,
      );
      await client.query(
        `with e as (insert into public.rt_effects(org_id,run_id,node_id,toolkit,tool,tool_version,effect,args_hash,idempotency_key,status)
        values ($1,$2,'n','fake','list','1','read','hash','test','succeeded') returning id)
        insert into public.rt_receipts(org_id,effect_id,payload_hash,summary) select $1,id,'hash','{}' from e`,
        values,
      );
      await client.query(
        "insert into public.rt_events(org_id,run_id,type,data) values ($1,$2,'done','{}')",
        values,
      );
      await client.query(
        "insert into public.rt_memory_items(org_id,scope,scope_id,text,source_run) values ($1,'workspace',$1,'fixture',$2)",
        values,
      );
      await client.query(
        "insert into public.rt_workflows(org_id,name) values ($1,'fixture')",
        [org],
      );
    }
    await identity(client, a.user);
    for (const role of ["authenticated", "rt_worker"]) {
      await client.query("set local role " + role);
      for (const table of [
        "rt_runs",
        "rt_effects",
        "rt_receipts",
        "rt_events",
        "rt_memory_items",
        "rt_workflows",
      ]) {
        const result = await client.query(
          "select org_id from public." +
            table +
            " where org_id=any($1::uuid[])",
          [[a.org, b.org]],
        );
        assert.deepEqual(result.rows, [{ org_id: a.org }], table + " " + role);
      }
      await client.query("reset role");
    }
    await client.query("set local role rt_worker");
    assert.equal(await claim(queries(client), b.org, "intruder"), null);
    assert.equal(
      (await claim(queries(client), a.org, "member"))?.org_id,
      a.org,
    );
  } finally {
    await client.query("rollback");
    client.release();
    await pool.end();
  }
});

test("independent PostgreSQL sessions contend for the same free-plan capacity", async () => {
  const pool = localPool();
  const setup = await pool.connect();
  let fixture: { org: string; user: string } | undefined;
  try {
    await setup.query("begin");
    // Keep this committed concurrency fixture free of unrelated legacy
    // onboarding side effects (including permanent audit entries). COMMIT
    // restores the normal trigger configuration before any runtime operation.
    await setup.query("set local session_replication_role = replica");
    fixture = await seedOrg(setup);
    await setup.query("commit");
    const { org, user } = fixture;
    for (const key of ["first", "second"])
      await createRun(pgDb(pool, user), org, key, "task");
    const first = await pool.connect();
    const second = await pool.connect();
    try {
      for (const connection of [first, second]) {
        await connection.query("begin");
        await identity(connection, user);
        await connection.query("set local role rt_worker");
      }
      // Hold the winner's transaction open until the other session has polled.
      const claims = await Promise.all([
        claim(queries(first), org, "a"),
        claim(queries(second), org, "b"),
      ]);
      assert.equal(claims.filter(Boolean).length, 1);
      await first.query("commit");
      await second.query("commit");
      await second.query("begin");
      await identity(second, user);
      await second.query("set local role rt_worker");
      assert.equal(await claim(queries(second), org, "after-commit"), null);
      assert.equal(
        (
          await setup.query(
            "select count(*)::int as n from public.rt_runs where org_id=$1 and status='running'",
            [org],
          )
        ).rows[0].n,
        1,
      );
    } finally {
      await first.query("rollback");
      await second.query("rollback");
      first.release();
      second.release();
    }
  } finally {
    await setup.query("rollback");
    try {
      if (fixture) {
        await setup.query("begin");
        for (const [table, column] of [
          ["rt_runs", "org_id"],
          ["organization_members", "organization_id"],
          ["organizations", "id"],
        ]) {
          await setup.query(
            "delete from public." + table + " where " + column + "=$1",
            [fixture.org],
          );
        }
        await setup.query("delete from auth.users where id=$1", [fixture.user]);
        await setup.query("commit");
      }
    } finally {
      setup.release(true);
      await pool.end();
    }
  }
});
test("members of the same workspace cannot read each other's private chat evidence or memory", async () => {
  const pool = localPool(),
    client = await pool.connect();
  try {
    await client.query("begin");
    const { org, user } = await seedOrg(client);
    const peer = randomUUID(),
      run = randomUUID();
    await client.query("insert into auth.users(id) values($1)", [peer]);
    await client.query(
      "insert into public.organization_members(organization_id,user_id,role) values($1,$2,'member')",
      [org, peer],
    );
    await client.query(
      "insert into public.rt_runs(org_id,user_id,id,kind,request_key,private_chat) values($1,$2,$3,'interactive','private',true)",
      [org, user, run],
    );
    await client.query(
      "insert into public.rt_steps(org_id,run_id,node_id,kind) values($1,$2,'lookup','call')",
      [org, run],
    );
    await client.query(
      `with effect as (insert into public.rt_effects(org_id,run_id,node_id,toolkit,tool,tool_version,effect,args_hash,idempotency_key,status)
      values($1,$2,'lookup','fake','find','1','read','args','key','succeeded') returning id)
      insert into public.rt_receipts(org_id,effect_id,payload_hash,summary) select $1,id,'proof','{}' from effect`,
      [org, run],
    );
    await client.query(
      "insert into public.rt_events(org_id,run_id,type,data) values($1,$2,'chat','{}')",
      [org, run],
    );
    await client.query(
      "insert into public.rt_memory_items(org_id,scope,scope_id,text,source_run) values($1,'user',$2,'private',$3)",
      [org, user, run],
    );
    for (const member of [user, peer]) {
      await identity(client, member);
      await client.query("set local role authenticated");
      for (const table of [
        "rt_runs",
        "rt_steps",
        "rt_effects",
        "rt_receipts",
        "rt_events",
        "rt_memory_items",
      ]) {
        const result = await client.query(
          "select id from public." + table + " where org_id=$1",
          [org],
        );
        assert.equal(result.rows.length > 0, member === user, table);
      }
      await client.query("reset role");
    }
  } finally {
    await client.query("rollback");
    client.release();
    await pool.end();
  }
});
test("Phase 5 RLS protects a workflow owner's definitions, reviews and trigger history from a workspace peer", async () => {
  const pool = localPool(),
    client = await pool.connect();
  try {
    await client.query("begin");
    const owner = await seedOrg(client),
      peer = await seedOrg(client);
    await client.query(
      "insert into public.organization_members(organization_id,user_id,role) values($1,$2,'member')",
      [owner.org, peer.user],
    );
    const w = randomUUID(),
      v = randomUUID(),
      trigger = randomUUID();
    await client.query(
      "insert into public.rt_workflows(id,org_id,name,owner_id) values($1,$2,'private',$3)",
      [w, owner.org, owner.user],
    );
    await client.query(
      "insert into public.rt_workflow_versions(id,org_id,workflow_id,version,spec,spec_hash) values($1,$2,$3,1,'{}','hash')",
      [v, owner.org, w],
    );
    await client.query(
      "insert into public.rt_workflow_reviews(org_id,version_id,reviewer,spec_hash) values($1,$2,$3,'hash')",
      [owner.org, v, owner.user],
    );
    await client.query(
      "insert into public.rt_triggers(id,org_id,workflow_version_id,kind,config) values($1,$2,$3,'event','{}')",
      [trigger, owner.org, v],
    );
    await client.query(
      "insert into public.rt_trigger_events(org_id,trigger_id,fire_key) values($1,$2,'fixture')",
      [owner.org, trigger],
    );
    await identity(client, peer.user);
    await client.query("set local role rt_worker");
    for (const table of [
      "rt_workflows",
      "rt_workflow_versions",
      "rt_workflow_reviews",
      "rt_triggers",
      "rt_trigger_events",
    ])
      assert.equal(
        (
          await client.query(
            "select * from public." + table + " where org_id=$1",
            [owner.org],
          )
        ).rowCount,
        0,
      );
  } finally {
    await client.query("rollback");
    client.release();
    await pool.end();
  }
});
