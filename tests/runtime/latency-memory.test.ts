import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { TurnPool } from "../../src/lib/runtime/alex/worker-pool";
import { ShortCache } from "../../src/lib/runtime/cache";
import {
  memoryClauses,
  selectedMemories,
} from "../../src/lib/runtime/alex/memory-clauses";
import { conversationPrefix } from "../../src/lib/runtime/alex/token-stream";

test("Clause selection stores original multi-fact and paraphrase-prone text", () => {
  const input = "my name is Ahmed, remember that I own Auvantra";
  const clauses = memoryClauses(input);
  assert.deepEqual(selectedMemories(clauses, [1, 2]), [
    "my name is Ahmed",
    "remember that I own Auvantra",
  ]);
  assert.deepEqual(
    selectedMemories(
      memoryClauses(
        "Remember: I'm the co-founder; my preferred handle is A.J.",
      ),
      [1, 2],
    ),
    ["Remember: I'm the co-founder", "my preferred handle is A.J"],
  );
  assert.equal(selectedMemories(memoryClauses(""), []), null);
  for (const selection of [[0], [3], [1, 1], [1.2], ["1"], "a paraphrase"])
    assert.equal(selectedMemories(clauses, selection), null);
  assert.equal(selectedMemories(["api_key=secret"], [1]), null);
});

test("Two organizations overlap and a noisy tenant cannot fill the pool", async () => {
  const pool = new TurnPool(2);
  const starts: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const jobs = Array.from({ length: 100 }, (_, i) => ({
    org_id: "a",
    user_id: "u",
    id: String(i),
  }));
  jobs.push({ org_id: "b", user_id: "v", id: "b" });
  pool.submit(jobs, async (job) => {
    starts.push(job.org_id);
    await gate;
  });
  await delay(0);
  assert.deepEqual(starts, ["a", "b"]);
  assert.equal(pool.size, 2);
  pool.submit(jobs, async () => {
    assert.fail("already active tenant");
  });
  release();
  await pool.drain();
  assert.equal(pool.size, 0);
});

test("Round-robin selection advances beyond a busy first tenant", async () => {
  const pool = new TurnPool(2);
  const jobs = ["a", "b", "c", "d"].map((org_id) => ({
    org_id,
    user_id: org_id,
    id: org_id,
  }));
  const starts: string[] = [];
  for (let round = 0; round < 2; round++) {
    pool.submit(jobs, async (job) => {
      starts.push(job.org_id);
    });
    await pool.drain();
  }
  assert.deepEqual(starts, ["a", "b", "c", "d"]);
});

test("Cache single-flights, isolates keys, expires, invalidates and evicts failures", async () => {
  const cache = new ShortCache<number>(15, 2);
  let calls = 0;
  const load = async () => ++calls;
  assert.deepEqual(
    await Promise.all([cache.get("org/a", load), cache.get("org/a", load)]),
    [1, 1],
  );
  assert.equal(await cache.get("org/b", load), 2);
  cache.invalidate("org/a");
  assert.equal(await cache.get("org/a", load), 3);
  await delay(20);
  assert.equal(await cache.get("org/a", load), 4);
  await assert.rejects(
    cache.get("fail", async () => {
      throw Error("fail");
    }),
  );
  assert.equal(await cache.get("fail", load), 5);
});

test("Streaming decodes partial JSON escapes and withholds non-conversational decisions", () => {
  assert.equal(
    conversationPrefix('{"decision":"discuss","text":"Hello'),
    "Hello",
  );
  assert.equal(
    conversationPrefix('{"decision":"discuss","text":"Hi \\u00'),
    "Hi ",
  );
  assert.equal(
    conversationPrefix('{"decision":"discuss","text":"Hi \\u00e9'),
    "Hi é",
  );
  assert.equal(conversationPrefix('{"decision":"act","text":"Done'), "");
  assert.equal(conversationPrefix('{"text":"Hey","decision":"greet"}'), "");
});

test("Timing events stay bounded and reject an expired worker lease", async (t) => {
  const { harness, orgA } = await import("./harness");
  const { createRun, claim } = await import("../../src/lib/runtime/store");
  const { timing } = await import("../../src/lib/runtime/timing");
  const db = await harness(t);
  const run = await createRun(db, orgA, "timing-cap", "interactive");
  const lease = (await claim(db, orgA, "old"))!;
  await timing(db, lease, "context", 12.5);
  const [event] = await db.query<{ data: object }>(
    "select data from public.rt_events where org_id=$1 and run_id=$2 and type='timing'",
    [orgA, run.id],
  );
  assert.deepEqual(event.data, { stage: "context", ms: 12.5, ok: true });
  await db.query(
    "insert into public.rt_events(org_id,run_id,type,data) select $1,$2,'timing','{}' from generate_series(1,255)",
    [orgA, run.id],
  );
  await timing(db, lease, "context", 20);
  const [count] = await db.query<{ n: number }>(
    "select count(*)::int n from public.rt_events where org_id=$1 and run_id=$2 and type='timing'",
    [orgA, run.id],
  );
  assert.equal(count.n, 256);
  await db.query(
    "update public.rt_runs set lease_until=now()-interval '1 second' where org_id=$1 and id=$2",
    [orgA, run.id],
  );
  assert.ok(await claim(db, orgA, "replacement"));
  await assert.rejects(timing(db, lease, "context", 1), /lease lost/);
});

test("Database candidate window includes a second org behind over 64 older turns", async (t) => {
  const { harness, orgA, orgB, userA, userB } = await import("./harness");
  const db = await harness(t);
  await db.query(
    "insert into public.rt_chat_flags(org_id,enabled,limits,context_bytes) values($1,true,'{}',2048),($2,true,'{}',2048)",
    [orgA, orgB],
  );
  await db.query(
    `with conversations as (
    insert into public.chat_conversations(organization_id,id,user_id,title)
    select $1::uuid,gen_random_uuid(),$3::uuid,'a' from generate_series(1,100)
    union all select $2::uuid,gen_random_uuid(),$4::uuid,'b' returning *
  ), runs as (
    insert into public.rt_runs(org_id,user_id,conversation_id,request_key,kind,created_at)
    select organization_id,user_id,id,id::text,'interactive',case when organization_id=$1 then now()-interval '1 hour' else now() end from conversations returning *
  ) insert into public.rt_chat_turns(org_id,id,user_id,conversation_id,request_id)
    select org_id,id,user_id,conversation_id,gen_random_uuid() from runs`,
    [orgA, orgB, userA, userB],
  );
  const jobs = await db.query<{ org_id: string }>(
    "select * from public.rt_chat_jobs()",
  );
  assert.equal(jobs.length, 64);
  assert.ok(jobs.slice(0, 2).some((j) => j.org_id === orgB));
});
