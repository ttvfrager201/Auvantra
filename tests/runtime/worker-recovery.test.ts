import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { Pool } from "pg";
import { leaseGuard } from "../../src/lib/runtime/lease-guard";
import { LeaseLost, type Lease } from "../../src/lib/runtime/store";
import { ShortCache } from "../../src/lib/runtime/cache";
import {
  conversationPrefix,
  tokenStream,
} from "../../src/lib/runtime/alex/token-stream";
import { pgDb, type Db } from "../../src/lib/runtime/db";
import { orgA, userA, userB } from "./harness";

const lease = {
  org_id: orgA,
  id: "aaaaaaaa-0000-4000-8000-000000000008",
  attempt: 1,
  lease_owner: "worker",
} as Lease;
async function until(predicate: () => boolean) {
  for (let i = 0; i < 200 && !predicate(); i++) await delay(5);
  assert.ok(predicate());
}

test("A transient heartbeat failure retries without losing ownership; renewals never overlap", async () => {
  let calls = 0,
    active = 0,
    max = 0;
  const events: unknown[] = [];
  const guard = leaseGuard(
    lease,
    async () => {
      calls++;
      active++;
      max = Math.max(max, active);
      await delay(5);
      active--;
      if (calls === 1)
        throw Object.assign(Error("do not log this secret"), {
          code: "ECONNRESET",
        });
    },
    { intervalMs: 5, leaseMs: 5000, log: (e) => events.push(e) },
  );
  await until(() => calls >= 3);
  assert.equal(guard.signal.aborted, false);
  await guard.stop();
  assert.equal(max, 1);
  assert.ok(JSON.stringify(events).includes("heartbeat_failed"));
  assert.ok(!JSON.stringify(events).includes("secret"));
});

test("Definitive lease loss aborts work; an unresponsive renewal cannot keep a lease alive", async () => {
  const lost = leaseGuard(
    lease,
    async () => {
      throw new LeaseLost();
    },
    { intervalMs: 1, leaseMs: 5000, log: () => {} },
  );
  await until(() => lost.signal.aborted);
  await lost.stop();
  const expired = leaseGuard(lease, async () => {}, {
    intervalMs: 1000,
    leaseMs: 20,
    log: () => {},
  });
  await until(() => expired.signal.aborted);
  await expired.stop();
});

test("Cache TTL starts after a slow lookup, not before it", async () => {
  const cache = new ShortCache<number>(10);
  let calls = 0,
    complete!: (n: number) => void;
  const first = cache.get("tenant/user/agent", () => {
    calls++;
    return new Promise((r) => {
      complete = r;
    });
  });
  await delay(20);
  const duplicate = cache.get("tenant/user/agent", async () => ++calls);
  complete(7);
  assert.deepEqual(await Promise.all([first, duplicate]), [7, 7]);
  assert.equal(calls, 1);
  assert.equal(cache.peek("tenant/user/agent"), 7);
});

test("Streaming coalesces provider bursts into one outstanding database write", async () => {
  let inserts = 0,
    inFlight = 0,
    max = 0;
  const parts: string[] = [];
  const db = {
    transaction: async (work: any) =>
      work({
        query: async (sql: string, values: unknown[]) => {
          if (sql.startsWith("select id")) return [{ id: lease.id }];
          inserts++;
          inFlight++;
          max = Math.max(max, inFlight);
          await delay(5);
          parts.push(JSON.parse(values[2] as string).text);
          inFlight--;
          return [];
        },
      }),
  } as Db;
  const tokens = tokenStream(db, lease);
  tokens.onText('{"decision":"discuss","text":"');
  for (let i = 0; i < 2000; i++) tokens.onText("x");
  await tokens.flush();
  assert.equal(parts.join(""), "x".repeat(2000));
  assert.equal(max, 1);
  assert.ok(inserts <= 3);
  assert.equal(
    conversationPrefix('{"decision":"discuss","text":"\n' + "x".repeat(20000)),
    "",
  );
});

test("Database setup batches role and validated subject locally and resets on commit or rollback", async () => {
  const commands: string[] = [];
  const client = {
    query: async (sql: string) => {
      commands.push(sql);
      if (sql === "select fail")
        throw Error("secret query parameters must never be logged");
      return { rows: [] };
    },
    release: () => {},
  };
  const pool = {
    connect: async () => client,
    waitingCount: 0,
    idleCount: 1,
    totalCount: 1,
  } as unknown as Pool;
  await pgDb(pool, userA).query("select 1");
  await pgDb(pool, userB).query("select 2");
  assert.equal(commands.length, 6);
  assert.ok(commands[0].startsWith("begin; set local role rt_worker;"));
  assert.ok(commands[0].includes(userA));
  assert.ok(commands[3].includes(userB));
  assert.equal(commands[2], "commit");
  assert.equal(commands[5], "commit");
  await assert.rejects(pgDb(pool, userA).query("select fail"));
  assert.equal(commands.at(-1), "rollback");
  assert.throws(
    () => pgDb(pool, "x';reset role;--"),
    /Invalid runtime subject/,
  );
});
