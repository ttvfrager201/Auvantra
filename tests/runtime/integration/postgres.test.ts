import { verifySnapshotCli } from "./snapshot";
import { approveAction } from "../../../src/lib/runtime/dispatch";
import { scheduleDue } from "../../../src/lib/runtime/automations/runs";
import { workflowKey } from "../../../src/lib/runtime/ownership";
import { testProxyReconnect } from "./proxy";
import { fakePolicy, fakeBudgets } from "../fixtures/gateway";
import {
  reserve,
  dispatchMark,
  fenced,
} from "../../../src/lib/runtime/gateway/accounting";
import { loadPolicy } from "../../../src/lib/runtime/gateway/policy";
import { lockLease } from "../../../src/lib/runtime/store";
import { claimTurn } from "../../../src/lib/runtime/alex/turns";
import { owner, guardedDispatch } from "../../../src/lib/runtime/ownership";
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
async function seedOrg(client: PoolClient, paid = false) {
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
  if (paid)
    await client.query(
      "update public.subscriptions set status=\x27active\x27,plan_id=\x27pro\x27,period_end=now()+interval \x271 month\x27 where organization_id=$1",
      [org],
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
    const { org, user } = await seedOrg(client, true);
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
    const owner = await seedOrg(client, true),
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
test("PostgreSQL serializes competing spend and write owners, preserves uncertain writes on rollback and fences expired leases", async () => {
  const pool = localPool(),
    client = await pool.connect();
  try {
    const { org, user } = await seedOrg(client, true),
      db = pgDb(pool, user);
    await client.query(
      "insert into public.rt_routing_policy(org_id,version,policy,budgets) values($1,1,$2,$3)",
      [
        org,
        JSON.stringify(fakePolicy),
        JSON.stringify({ ...fakeBudgets, orgPeriodMicros: 100 }),
      ],
    );
    const p = await loadPolicy(db, org),
      leases = [];
    for (const k of ["a", "b"]) {
      const run = await createRun(db, org, k, "task", { userId: user });
      const l = await claimTurn(db, org, run.id, k);
      assert.ok(l);
      leases.push(l);
      await db.query(
        "insert into public.rt_steps(org_id,run_id,node_id,kind) values($1,$2,'test','call')",
        [org, l.id],
      );
    }
    const charges = await Promise.allSettled(
      leases.map((l) =>
        fenced(db, l, (tx) =>
          reserve(
            tx,
            l,
            { node: "test", operation: "one", ordinal: 1, digest: "fixture" },
            p,
            { kind: "tool", tokens: 0, upper: 75, endpoint: "fixture" },
          ),
        ),
      ),
    );
    assert.equal(charges.filter((c) => c.status === "fulfilled").length, 1);
    assert.equal(
      (
        await client.query(
          "select count(*)::int n from public.usage_reservations where organization_id=$1 and meter='work_credits'",
          [org],
        )
      ).rows[0].n,
      1,
    );
    const key = "a".repeat(64),
      op = "b".repeat(64);
    const contenders = await Promise.allSettled(
      (["legacy", "runtime"] as const).map((e) => owner(db, org, key, e, op)),
    );
    const winner = contenders.find((c) => c.status === "fulfilled");
    assert.ok(winner?.status === "fulfilled");
    assert.equal(contenders.filter((c) => c.status === "fulfilled").length, 1);
    await client.query(
      "insert into public.rt_rollout(org_id,halted) values($1,true)",
      [org],
    );
    await assert.rejects(owner(db, org, key, winner.value));
    await client.query(
      "update public.rt_rollout set halted=false where org_id=$1",
      [org],
    );
    assert.equal(
      await owner(
        db,
        org,
        key,
        winner.value === "legacy" ? "runtime" : "legacy",
      ),
      winner.value,
    );
    await assert.rejects(owner(db, org, key, winner.value, op));
    assert.equal(
      (
        await client.query(
          "select status from public.rt_external_writes where org_id=$1",
          [org],
        )
      ).rows[0].status,
      "unknown",
    );
    assert.equal(
      (
        await client.query(
          "select count(*)::int n from public.rt_rollout_audit where org_id=$1",
          [org],
        )
      ).rows[0].n,
      2,
    );
    const key2 = "c".repeat(64);
    await assert.rejects(
      db.transaction(async (tx) => {
        await owner(tx, org, key2, "runtime", op);
        throw Error("rollback");
      }),
    );
    assert.equal(await owner(db, org, key2, "legacy", op), "legacy");
    const slowLease = leases[1],
      lateKey = "d".repeat(64);
    await assert.rejects(
      guardedDispatch(
        db,
        org,
        { engine: "runtime", key: lateKey, write: true, lease: slowLease },
        { tool: "create", accountId: "test", args: {} },
        async () => {
          await client.query(
            "update public.rt_runs set lease_until=now()-interval '1 second' where id=$1",
            [slowLease.id],
          );
          assert.ok(await claimTurn(db, org, slowLease.id, "new-owner"));
          return { confirmed: true };
        },
        (r) => r.confirmed,
      ),
      /lease lost/,
    );
    assert.equal(
      (
        await client.query(
          "select status from public.rt_external_writes where org_id=$1 and execution_key=$2",
          [org, lateKey],
        )
      ).rows[0].status,
      "unknown",
    );
    const l = leases[0];
    await client.query(
      "update public.rt_runs set lease_until=now()-interval '1 second' where id=$1",
      [l.id],
    );
    assert.ok(await claimTurn(db, org, l.id, "replacement"));
    await assert.rejects(db.transaction((tx) => lockLease(tx, l)));
  } finally {
    client.release();
    await pool.end();
  }
});
test("PostgreSQL schedulers, legacy ownership and simultaneous approval decisions admit one occurrence", async () => {
  const pool = localPool(),
    c = await pool.connect();
  try {
    const o = await seedOrg(c, true),
      agent = randomUUID(),
      w = randomUUID(),
      v = randomUUID(),
      tr = randomUUID(),
      due = new Date(),
      source = randomUUID();
    const limits = {
      costMicros: 100000,
      steps: 10,
      toolCalls: 10,
      externalActions: 3,
      parallelism: 2,
      runtimeMs: 30000,
    };
    await c.query(
      "insert into public.agents(id,organization_id,name,template,instructions) values($1,$2,'Fixture','Sales','Synthetic scheduler fixture')",
      [agent, o.org],
    );
    await c.query("insert into public.rt_automation_flags values($1,true,$2)", [
      o.org,
      JSON.stringify(limits),
    ]);
    await c.query(
      "insert into public.rt_rollout(org_id,automations) values($1,true)",
      [o.org],
    );
    await c.query(
      "insert into public.rt_routing_policy(org_id,version,policy,budgets) values($1,1,$2,$3)",
      [o.org, JSON.stringify(fakePolicy), JSON.stringify(fakeBudgets)],
    );
    await c.query(
      "insert into public.rt_workflows(id,org_id,name,owner_id,agent_id,source_key) values($1,$2,'Fixture',$3,$4,$5)",
      [w, o.org, o.user, agent, "import/wf_versions/" + source],
    );
    await c.query(
      "insert into public.rt_workflow_versions(id,org_id,workflow_id,version,spec,spec_hash) values($1,$2,$3,1,$4,'fixture')",
      [
        v,
        o.org,
        w,
        JSON.stringify({
          plan: { objective: "Count records", limits },
          trigger: {
            kind: "schedule",
            schedule: { kind: "interval", minutes: 5, timezone: "UTC" },
          },
        }),
      ],
    );
    await c.query(
      "update public.rt_workflows set lifecycle='active',current_version=$2 where id=$1",
      [w, v],
    );
    await c.query(
      "insert into public.rt_workflow_reviews(org_id,version_id,reviewer,spec_hash) values($1,$2,$3,'fixture')",
      [o.org, v, o.user],
    );
    await c.query(
      "insert into public.rt_triggers(id,org_id,workflow_version_id,kind,config,next_fire_at) values($1,$2,$3,'schedule','{}',$4)",
      [tr, o.org, v, due],
    );
    const db = pgDb(pool, o.user),
      runs = await Promise.all(
        [1, 2].map(() => scheduleDue(db, { ...o, agent }, tr, due)),
      );
    assert.equal(runs.filter(Boolean).length, 1);
    const run = runs.find(Boolean)!;
    assert.equal(
      await owner(
        db,
        o.org,
        workflowKey(source, "schedule:" + due.getTime()),
        "legacy",
      ),
      "runtime",
    );
    assert.equal(
      (
        await c.query(
          "select count(*)::int n from public.rt_trigger_events where trigger_id=$1",
          [tr],
        )
      ).rows[0].n,
      1,
    );
    assert.equal(
      (await c.query("select status from public.rt_runs where id=$1", [run]))
        .rows[0].status,
      "queued",
    );
    assert.equal(
      (
        await c.query(
          "select count(*)::int n from public.usage_reservations where organization_id=$1 and meter='workflow_runs'",
          [o.org],
        )
      ).rows[0].n,
      1,
    );
    await db.query(
      "insert into public.rt_steps(org_id,run_id,node_id,kind) values($1,$2,'n','call')",
      [o.org, run],
    );
    const [a] = await db.query<{ id: string }>(
      "insert into public.rt_approvals(org_id,run_id,node_id,action_hash,requested_for,expires_at) values($1,$2,'n','digest',$3,now()+interval '1 hour') returning id",
      [o.org, run, o.user],
    );
    assert.deepEqual(
      (
        await Promise.all(
          [1, 2].map(() => approveAction(db, o.org, run, a.id, "digest")),
        )
      ).sort(),
      [false, true],
    );
  } finally {
    c.release();
    await pool.end();
  }
});
test("Browser reconnect through a streaming reverse proxy receives every committed cursor once", async () => {
  const pool = localPool(),
    c = await pool.connect();
  try {
    const o = await seedOrg(c),
      agent = randomUUID(),
      conversation = randomUUID(),
      run = randomUUID();
    await c.query(
      "insert into public.agents(id,organization_id,name,template,instructions) values($1,$2,'Fixture','Sales','Synthetic stream fixture')",
      [agent, o.org],
    );
    await c.query(
      "insert into public.chat_conversations(id,organization_id,user_id,agent_id) values($1,$2,$3,$4)",
      [conversation, o.org, o.user, agent],
    );
    await c.query(
      "insert into public.rt_runs(id,org_id,user_id,agent_id,conversation_id,kind,private_chat,request_key) values($1,$2,$3,$4,$5,'interactive',true,'proxy')",
      [run, o.org, o.user, agent, conversation],
    );
    await c.query(
      "insert into public.rt_chat_turns(id,org_id,user_id,conversation_id,request_id) values($1,$2,$3,$4,$5)",
      [run, o.org, o.user, conversation, randomUUID()],
    );
    await testProxyReconnect(
      pgDb(pool, o.user),
      { ...o, agent, conversation },
      run,
    );
  } finally {
    c.release();
    await pool.end();
  }
});
test("Snapshot backfill dry-run, repeated apply and verification preserve ownership, approvals and tombstones", async () => {
  const pool = localPool(),
    c = await pool.connect();
  try {
    await verifySnapshotCli(c, await seedOrg(c, true));
  } finally {
    c.release();
    await pool.end();
  }
});
test("Rollout operators, aggregate observers and member workers have separate privileges", async () => {
  const pool = localPool(),
    c = await pool.connect();
  try {
    await c.query("begin");
    const o = await seedOrg(c);
    for (const role of ["anon", "authenticated", "rt_worker"]) {
      const {
        rows: [p],
      } = await c.query(
        "select has_function_privilege($1,'public.rt_operational_report()','execute') report,has_function_privilege($1,'public.rt_reconcile_write(uuid,uuid,text,text,text,text)','execute') reconcile,has_table_privilege($1,'public.rt_rollout','update') toggle",
        [role],
      );
      assert.deepEqual(p, { report: false, reconcile: false, toggle: false });
    }
    await c.query("set local role rt_rollout_operator");
    await c.query(
      "insert into public.rt_rollout(org_id,halted) values($1,true)",
      [o.org],
    );
    await c.query("reset role");
    assert.equal(
      (
        await c.query(
          "select current_value->>'halted' halted from public.rt_rollout_audit where org_id=$1",
          [o.org],
        )
      ).rows[0].halted,
      "true",
    );
    await c.query("set local role rt_observer");
    const report = (
      await c.query("select public.rt_operational_report() report")
    ).rows[0].report;
    assert.equal(report.window, "24h");
    assert.ok(Array.isArray(report.byClass));
    assert.ok("unknown_charges" in report.backlog);
    assert.equal(
      (
        await c.query(
          "select has_table_privilege(current_user,'public.rt_receipts','select') raw",
        )
      ).rows[0].raw,
      false,
    );
  } finally {
    await c.query("rollback");
    c.release();
    await pool.end();
  }
});
