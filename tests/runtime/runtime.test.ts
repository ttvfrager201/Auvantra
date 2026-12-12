import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Db } from "../../src/lib/runtime/db";
import {
  beginDispatch,
  executeEffect,
  reconcileEffect,
  ToolError,
  type ToolCall,
} from "../../src/lib/runtime/effects";
import {
  addStep,
  appendEvent,
  claim,
  createRun,
  heartbeat,
  inspectRun,
  reapExpired,
  release,
  resumeAfterReconnect,
  transitionStep,
  type Lease,
} from "../../src/lib/runtime/store";
import { FakeComposio, FakeGateway } from "./fakes";
import { harness, orgA, orgB, userA, userB, subject } from "./harness";
import { killWorker } from "./worker-loss";

function call(
  node: string,
  mode: ToolCall["mode"] = "write",
  itemKey = node,
): ToolCall {
  return {
    node,
    mode,
    itemKey,
    toolkit: "fixture",
    tool: mode,
    version: "1",
    args: { name: itemKey },
  };
}
async function working(t: TestContext) {
  const db = await harness(t);
  await createRun(db, orgA, "primary", "task");
  const lease = await claim(db, orgA, "first");
  assert.ok(lease);
  return { db, lease };
}
async function start(db: Db, lease: Lease, node: string) {
  await addStep(db, lease, node, "call");
  await transitionStep(db, lease, node, "pending", "running");
}
async function expire(db: Db, lease: Lease) {
  await db.query(
    "update public.rt_runs set lease_until=clock_timestamp()-interval '1 second' where org_id=$1 and id=$2",
    [lease.org_id, lease.id],
  );
}

test("A4: replacement worker resumes 20 creates from committed receipts after worker loss at 10", async (t) => {
  const { db, lease } = await working(t);
  const provider = new FakeComposio();
  const items = Array.from({ length: 20 }, (_, i) => "record-" + i);
  provider.script(
    "write",
    ...items.map((id) => ({ summary: { id }, providerRef: id })),
  );
  await start(db, lease, "create");
  await killWorker(
    db,
    lease,
    items.map((item) => call("create", "write", item)),
    provider,
    { receipts: 10 },
  );
  assert.equal((await inspectRun(db, orgA, lease.id)).receipts.length, 10);
  await expire(db, lease);
  const replacement = await claim(db, orgA, "second");
  assert.ok(replacement);
  for (const item of items) {
    const result = await executeEffect(
      db,
      replacement,
      call("create", "write", item),
      provider,
    );
    assert.equal(result.status, "succeeded");
    assert.equal(result.receipt.provider_ref, item);
  }
  await transitionStep(db, replacement, "create", "running", "succeeded");
  await release(db, replacement, "completed");
  const snapshot = await inspectRun(db, orgA, lease.id);
  assert.equal(snapshot.run?.status, "completed");
  assert.equal(snapshot.effects.length, 20);
  assert.equal(snapshot.receipts.length, 20);
  assert.equal(provider.calls.length, 20);
  assert.equal(new Set(provider.calls.map((c) => c.key)).size, 20);
});

test("A5: lost write receipt blocks only dependent work and preserves the tombstone", async (t) => {
  const { db, lease } = await working(t);
  const provider = new FakeComposio();
  provider.script("write", { summary: { id: 1 } }, { summary: { id: 2 } });
  await start(db, lease, "uncertain");
  await addStep(db, lease, "dependent", "call", ["uncertain"]);
  const uncertain = call("uncertain");
  await killWorker(db, lease, [uncertain], provider, "beforeReceipt");
  assert.deepEqual(await executeEffect(db, lease, uncertain, provider), {
    status: "dispatched",
  });
  await expire(db, lease);
  assert.equal(await reapExpired(db, orgA), 1);
  const next = await claim(db, orgA, "second");
  assert.ok(next);
  assert.deepEqual(await executeEffect(db, next, uncertain, provider), {
    status: "unknown",
  });
  await assert.rejects(
    transitionStep(db, next, "dependent", "pending", "running"),
  );
  await start(db, next, "independent");
  assert.equal(
    (await executeEffect(db, next, call("independent"), provider)).status,
    "succeeded",
  );
  await transitionStep(db, next, "independent", "running", "succeeded");
  await assert.rejects(release(db, next, "completed"));
  const snapshot = await inspectRun(db, orgA, lease.id);
  assert.equal(
    snapshot.effects.filter((e) => e.status === "unknown").length,
    1,
  );
  assert.equal(snapshot.receipts.length, 1);
  assert.equal(provider.calls.length, 2);
  await release(db, next, "partial");
});

test("A6: two 503s produce two recorded retries and a receipt on read attempt three", async (t) => {
  const { db, lease } = await working(t);
  await start(db, lease, "lookup");
  const provider = new FakeComposio(1);
  provider.script("read", new ToolError(503), new ToolError(503), {
    summary: { found: true },
  });
  const waits: number[] = [];
  const result = await executeEffect(
    db,
    lease,
    call("lookup", "read"),
    provider,
    {
      random: () => 0.25,
      wait: async (ms) => {
        waits.push(ms);
      },
    },
  );
  assert.equal(result.status, "succeeded");
  const snapshot = await inspectRun(db, orgA, lease.id);
  assert.equal(snapshot.effects[0].attempt, 3);
  assert.deepEqual(
    snapshot.events.map((e) => e.type),
    ["effect_retry", "effect_retry"],
  );
  assert.deepEqual(waits, [75, 150]);
  assert.equal(provider.calls.length, 3);
});

test("read attempts survive lease expiry and stop at the third retryable failure", async (t) => {
  const { db, lease } = await working(t);
  await start(db, lease, "read");
  const read = call("read", "read");
  assert.ok((await beginDispatch(db, lease, read)).send);
  await expire(db, lease);
  const replacement = await claim(db, orgA, "second");
  assert.ok(replacement);
  const provider = new FakeComposio();
  provider.script("read", new ToolError(429), new ToolError("timeout"));
  const timing = { random: () => 0, wait: async () => {} };
  assert.deepEqual(
    await executeEffect(db, replacement, read, provider, timing),
    { status: "failed" },
  );
  assert.deepEqual(
    await executeEffect(db, replacement, read, provider, timing),
    { status: "failed" },
  );
  assert.equal(provider.calls.length, 2);
});

test("write timeout stays unknown through retries and explicit not_applied reconciliation", async (t) => {
  const { db, lease } = await working(t);
  await start(db, lease, "send");
  const provider = new FakeComposio();
  provider.script("write", new ToolError("timeout"));
  assert.deepEqual(await executeEffect(db, lease, call("send"), provider), {
    status: "unknown",
  });
  const [effect] = (await inspectRun(db, orgA, lease.id)).effects;
  await reconcileEffect(db, lease, String(effect.id), {
    status: "not_applied",
  });
  assert.deepEqual(await executeEffect(db, lease, call("send"), provider), {
    status: "not_applied",
  });
  assert.equal(provider.calls.length, 1);
});

test("idempotent creation is scoped by organization and retains the first input", async (t) => {
  const db = await harness(t);
  const [a, b] = await Promise.all([
    createRun(db, orgA, "key", "task"),
    createRun(db, orgA, "key", "interactive"),
  ]);
  assert.equal(a.id, b.id);
  assert.notEqual((await createRun(db, orgB, "key", "task")).id, a.id);
  assert.equal(
    (await db.query("select kind from public.rt_runs where id=$1", [a.id]))[0]
      .kind,
    "task",
  );
});

test("two workers cannot claim one run; a previous generation of the same worker is fenced", async (t) => {
  const db = await harness(t);
  await createRun(db, orgA, "once", "task");
  const winners = (
    await Promise.all([claim(db, orgA, "one"), claim(db, orgA, "two")])
  ).filter((x) => x !== null);
  assert.equal(winners.length, 1);
  const old = winners[0];
  await heartbeat(db, old);
  await expire(db, old);
  const fresh = await claim(db, orgA, old.lease_owner);
  assert.equal(fresh?.attempt, old.attempt + 1);
  await assert.rejects(heartbeat(db, old), /lease lost/);
  await assert.rejects(appendEvent(db, old, "stale", {}), /lease lost/);
  await assert.rejects(release(db, old, "completed"), /lease lost/);
});

test("per-org plan cap admits two runs and releases capacity when one finishes", async (t) => {
  const db = await harness(t);
  await db.query(
    "update public.organizations set concurrent_jobs=2 where id=$1",
    [orgA],
  );
  for (const key of ["one", "two", "three"])
    await createRun(db, orgA, key, "task");
  const workers = (
    await Promise.all(["a", "b", "c"].map((w) => claim(db, orgA, w)))
  ).filter((x) => x !== null);
  assert.equal(workers.length, 2);
  assert.notEqual(workers[0].id, workers[1].id);
  await release(db, workers[0], "completed");
  assert.ok(await claim(db, orgA, "c"));
});

test("A9: query predicates and member policies isolate runs, effects, receipts and events", async (t) => {
  const db = await harness(t);
  await subject(db, userB);
  const run = await createRun(db, orgB, "b", "task");
  const b = await claim(db, orgB, "worker-b");
  assert.ok(b);
  await start(db, b, "create");
  const provider = new FakeComposio();
  provider.script("write", { summary: { id: 1 } });
  await executeEffect(db, b, call("create"), provider);
  await appendEvent(db, b, "done", {});
  await release(db, b, "queued");
  await subject(db, userA);
  assert.deepEqual(await inspectRun(db, orgA, run.id), {
    run: null,
    effects: [],
    receipts: [],
    events: [],
  });
  assert.equal(await claim(db, orgA, "worker-a"), null);
  await db.query("set role rt_worker");
  assert.equal(await claim(db, orgB, "worker-a"), null);
  assert.deepEqual(await inspectRun(db, orgB, run.id), {
    run: null,
    effects: [],
    receipts: [],
    events: [],
  });
  await db.query("reset role");
  await assert.rejects(
    db.query(
      "insert into public.rt_events(org_id,run_id,type,data) values ($1,$2,'done','{}')",
      [orgA, run.id],
    ),
    /foreign key/i,
  );
});

test("append-only evidence, events, usage and workflow versions reject UPDATE and DELETE", async (t) => {
  const { db, lease } = await working(t);
  await start(db, lease, "read");
  const provider = new FakeComposio();
  provider.script("read", { summary: [] });
  await executeEffect(db, lease, call("read", "read"), provider);
  await appendEvent(db, lease, "done", {});
  await db.query(
    "insert into public.rt_usage_ledger(org_id,run_id,kind,cost_micros,credits) values ($1,$2,'tool',0,0)",
    [orgA, lease.id],
  );
  await db.query(
    `with w as (insert into public.rt_workflows(org_id,name) values ($1,'test') returning id)
    insert into public.rt_workflow_versions(org_id,workflow_id,version,spec,spec_hash) select $1,id,1,'{}','hash' from w`,
    [orgA],
  );
  for (const table of [
    "rt_receipts",
    "rt_events",
    "rt_usage_ledger",
    "rt_workflow_versions",
  ]) {
    await assert.rejects(
      db.query("update public." + table + " set org_id=org_id"),
      /append-only/,
    );
    await assert.rejects(
      db.query("delete from public." + table),
      /append-only/,
    );
  }
});

test("fakes support cursor pages, expired auth and typed model replies", async (t) => {
  const { db, lease } = await working(t);
  const fake = new FakeComposio();
  fake.pages("read", [[1], [2]]);
  const read = call("list", "read");
  assert.deepEqual((await fake.execute({ ...read, args: {} }, "p1")).summary, {
    items: [1],
    nextCursor: "1",
  });
  assert.deepEqual(
    (await fake.execute({ ...read, args: { cursor: "1" } }, "p2")).summary,
    { items: [2], nextCursor: null },
  );
  await start(db, lease, "list");
  fake.script("read", new ToolError(401, true));
  assert.equal((await executeEffect(db, lease, read, fake)).status, "failed");
  assert.equal(
    (await inspectRun(db, orgA, lease.id)).run?.status,
    "waiting_reconnection",
  );
  const [rejected] = (await inspectRun(db, orgA, lease.id)).effects;
  assert.ok(
    await resumeAfterReconnect(db, orgA, lease.id, String(rejected.id)),
  );
  const renewed = await claim(db, orgA, "renewed");
  assert.ok(renewed);
  fake.script("read", { summary: [] });
  assert.equal(
    (await executeEffect(db, renewed, read, fake)).status,
    "succeeded",
  );
  const reply = {
    text: "ok",
    toolCalls: [],
    usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 },
    model: "fake",
    costMicros: 0,
  };
  const gateway = new FakeGateway([reply]);
  assert.equal(
    await gateway.chat({ tier: "haiku", messages: [], tools: [] }),
    reply,
  );
});
