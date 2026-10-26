import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { managedGeminiSettings } from "../src/lib/gemini/config";
import {
  groupKeyProjects,
  resolveKeyProjects,
} from "../src/lib/gemini/projects";
import { SqliteQuotaStore, RedisQuotaStore } from "../src/lib/gemini/store";
import { GeminiScheduler, type Route } from "../src/lib/gemini/scheduler";
import { quotaDay, nextQuotaReset } from "../src/lib/gemini/time";
import { classifyGeminiFailure } from "../src/lib/gemini/failure";
import { createManagedGemini } from "../src/lib/gemini/router";
import {
  GenerateContentResponse,
  type GenerateContentParameters,
} from "@google/genai";
import type { GeminiClient } from "../src/lib/gemini-routing";
import { generateToolChat } from "../src/lib/chat-generation";
import { createChatTools } from "../src/lib/chat-tools";
import { estimatedTokens, trimGeminiRequest } from "../src/lib/gemini/context";
const first = "gemini-3.5-flash-lite",
  second = "gemini-3.1-flash-lite";
const route: Route = { project: "project-one", model: first, key: "key-one" };
function fixture(
  overrides: Partial<ReturnType<typeof managedGeminiSettings>> = {},
) {
  const database = new DatabaseSync(":memory:");
  const settings = {
    ...managedGeminiSettings({
      GEMINI_API_KEY_1: "test-key",
      GEMINI_SMOOTH_RPM: "false",
    }),
    ...overrides,
  };
  const store = new SqliteQuotaStore(database);
  let now = Date.parse("2026-10-26T12:00:00Z");
  const waits: number[] = [];
  const scheduler = new GeminiScheduler(
    store,
    settings,
    () => now,
    async (ms) => {
      waits.push(ms);
      now += ms;
    },
  );
  return {
    database,
    settings,
    store,
    scheduler,
    waits,
    get now() {
      return now;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}
let sequence = 0;
async function attempt(
  f: ReturnType<typeof fixture>,
  routes: Route[] = [route],
  tokens = 100,
) {
  const id = `test-${sequence++}`;
  await f.scheduler.enqueue(id);
  const result = await f.scheduler.tryReserve(id, routes, tokens);
  if (!result.ticket)
    await f.store.mutate((state) => {
      state.queue = state.queue.filter((item) => item.id !== id);
    });
  return result;
}
test("RPM tracks actual calls with a 12/15 safety target and rolling expiry", async () => {
  const f = fixture();
  for (let i = 0; i < 12; i++) {
    const ticket = (await attempt(f)).ticket!;
    assert.ok(ticket);
    await f.scheduler.finish(ticket, 20);
  }
  const blocked = await attempt(f);
  assert.equal(blocked.ticket, undefined);
  assert.ok(blocked.waitMs >= 60000);
  f.advance(60001);
  assert.ok((await attempt(f)).ticket);
  f.database.close();
});
test("RPM capacity queues a request rather than issuing another immediate API call", async () => {
  const f = fixture({ queueWaitMs: 65000 });
  for (let i = 0; i < 12; i++) {
    const ticket = (await attempt(f)).ticket!;
    await f.scheduler.finish(ticket, 10);
  }
  const ticket = await f.scheduler.acquire([route], 100);
  assert.ok(ticket);
  assert.ok(f.waits.length > 0);
  assert.ok(f.now >= Date.parse("2026-10-26T12:00:00Z") + 60000);
  f.database.close();
});
test("RPD exhaustion rotates models and does not reset at UTC midnight", async () => {
  const f = fixture({
    limits: {
      [first]: { rpm: 15, tpm: 250000, rpd: 1 },
      [second]: { rpm: 15, tpm: 250000, rpd: 5 },
    },
  });
  const ticket = (await attempt(f)).ticket!;
  await f.scheduler.finish(ticket, 10);
  assert.equal(
    (await attempt(f, [route, { ...route, model: second }])).ticket?.route
      .model,
    second,
  );
  assert.equal(quotaDay(Date.parse("2026-10-27T00:01:00Z")), "2026-10-26");
  f.database.close();
});
test("TPM reserves estimates atomically then reconciles actual usage", async () => {
  const f = fixture();
  const ticket = (await attempt(f, [route], 190000)).ticket!;
  assert.equal((await attempt(f, [route], 20000)).ticket, undefined);
  await f.scheduler.finish(ticket, 1234);
  assert.ok((await attempt(f, [route], 20000)).ticket);
  const snapshot = await f.scheduler.snapshot([route]);
  assert.equal(snapshot.models[0].tpm, 21234);
  f.database.close();
});
test("same-project keys share daily/minute capacity; distinct configured projects do not", async () => {
  const settings = managedGeminiSettings({
    GEMINI_API_KEY_1: "first-key",
    GEMINI_API_KEY_2: "second-key",
    GEMINI_API_KEY_1_PROJECT: "12345",
    GEMINI_API_KEY_2_PROJECT: "12345",
  });
  assert.equal(groupKeyProjects(settings.keys).length, 1);
  const f = fixture({ limits: { [first]: { rpm: 15, tpm: 250000, rpd: 1 } } });
  const ticket = (await attempt(f)).ticket!;
  await f.scheduler.finish(ticket, 10);
  assert.equal(
    (await attempt(f, [{ ...route, key: "key-two" }])).unavailable,
    true,
  );
  assert.ok(
    (await attempt(f, [{ ...route, project: "project-two", key: "key-two" }]))
      .ticket,
  );
  settings.keys[1].project = "67890";
  assert.equal(groupKeyProjects(settings.keys).length, 2);
  settings.keys[1].project = undefined;
  assert.equal(groupKeyProjects(settings.keys).length, 1);
  assert.equal(groupKeyProjects(settings.keys)[0].identity, "unknown-shared");
  f.database.close();
});
test("project lookup verifies canonical ownership and rejects conflicting declarations", async () => {
  const keys = managedGeminiSettings({
    GEMINI_API_KEY_1: "lookup-a",
    GEMINI_API_KEY_2: "lookup-b",
  }).keys;
  const fetcher = (async () =>
    Response.json({
      parent: "projects/12345/locations/global",
    })) as typeof fetch;
  const resolved = await resolveKeyProjects(keys, "oauth", fetcher);
  assert.ok(resolved.every((key) => key.verified));
  assert.equal(groupKeyProjects(resolved).length, 1);
  await assert.rejects(
    resolveKeyProjects([{ ...keys[0], project: "99999" }], "oauth", fetcher),
    /does not match/,
  );
  const unresolved = await resolveKeyProjects(keys, undefined, fetcher);
  assert.ok(unresolved.every((key) => !key.project));
});
test("concurrent customers and workers share atomic durable counters", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "gemini-limit-"));
  const a = new DatabaseSync(path.join(directory, "quota.db")),
    b = new DatabaseSync(path.join(directory, "quota.db"));
  a.exec("PRAGMA busy_timeout=5000");
  b.exec("PRAGMA busy_timeout=5000");
  const settings = {
    ...managedGeminiSettings({
      GEMINI_API_KEY: "key",
      GEMINI_SMOOTH_RPM: "false",
    }),
    concurrency: 20,
  };
  const schedulers = [
    new GeminiScheduler(new SqliteQuotaStore(a), settings),
    new GeminiScheduler(new SqliteQuotaStore(b), settings),
  ];
  try {
    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        schedulers[i % 2].enqueue(`customer-${i}`),
      ),
    );
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        schedulers[i % 2].tryReserve(`customer-${i}`, [route], 100),
      ),
    );
    assert.equal(results.filter((result) => result.ticket).length, 12);
    const snapshot = await schedulers[1].snapshot([route]);
    assert.equal(snapshot.models[0].requestsToday, 12);
    assert.equal(snapshot.models[0].rpm, 12);
  } finally {
    a.close();
    b.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
test("global concurrency stays bounded even across independent projects", async () => {
  const f = fixture({ concurrency: 1 });
  assert.ok((await attempt(f)).ticket);
  assert.equal(
    (await attempt(f, [{ ...route, project: "other" }])).ticket,
    undefined,
  );
  f.advance(60001);
  assert.ok((await attempt(f, [{ ...route, project: "other" }])).ticket);
  f.database.close();
});
test("daily reset follows Pacific daylight saving transitions", () => {
  assert.equal(
    new Date(nextQuotaReset(Date.parse("2026-03-08T08:00:00Z"))).toISOString(),
    "2026-03-09T07:00:00.000Z",
  );
  assert.equal(
    new Date(nextQuotaReset(Date.parse("2026-11-01T07:00:00Z"))).toISOString(),
    "2026-11-02T08:00:00.000Z",
  );
});
test("daily provider exhaustion blocks a model until Pacific reset without repeated attempts", async () => {
  const f = fixture();
  const ticket = (await attempt(f)).ticket!;
  await f.scheduler.finish(ticket, 0, {
    status: 429,
    daily: true,
    retryMs: 1000,
  });
  assert.equal((await attempt(f)).unavailable, true);
  const snapshot = await f.scheduler.snapshot([route]);
  assert.equal(snapshot.models[0].available, false);
  assert.equal(snapshot.models[0].remainingToday, 0);
  f.advance(nextQuotaReset(f.now) - f.now + 1);
  assert.ok((await attempt(f)).ticket);
  f.database.close();
});
test("429 RetryInfo and Retry-After set a shared cooldown with no tight-loop retries", async () => {
  const failure = classifyGeminiFailure({
    status: 429,
    message: JSON.stringify({
      error: {
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.RetryInfo",
            retryDelay: "37.5s",
          },
        ],
      },
    }),
    headers: new Headers({ "Retry-After": "42" }),
  });
  assert.equal(failure.retryMs, 42000);
  assert.equal(failure.daily, false);
  assert.equal(
    classifyGeminiFailure({
      status: 429,
      message:
        "Quota exceeded GenerateRequestsPerDayPerProjectPerModel-FreeTier",
    }).daily,
    true,
  );
  const f = fixture();
  const ticket = (await attempt(f)).ticket!;
  await f.scheduler.finish(ticket, 0, failure);
  const result = await attempt(f);
  assert.ok(result.waitMs >= 42000);
  assert.equal(result.ticket, undefined);
  f.database.close();
});
test("zero quotas disable models and all unavailable routes produce a clear capacity error", async () => {
  const f = fixture({ limits: { [first]: { rpm: 0, tpm: 250000, rpd: 0 } } });
  await assert.rejects(
    f.scheduler.acquire([route], 100),
    /capacity is temporarily unavailable/,
  );
  assert.equal(
    (await f.scheduler.snapshot([route])).models[0].reason,
    "disabled_zero_quota",
  );
  f.database.close();
});
test("Redis CAS coordinates independent schedulers and fails closed on backend errors", async () => {
  let raw: string | null = null;
  const fetcher = (async (_url: unknown, init?: RequestInit) => {
    const command = JSON.parse(init?.body as string);
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (command[0] === "GET") return Response.json({ result: raw });
    assert.ok(command[1].includes("redis.call('GET'"));
    assert.ok(command[1].includes("redis.call('SET'"));
    if ((raw || "") === command[4]) {
      raw = command[5];
      return Response.json({ result: 1 });
    }
    return Response.json({ result: 0 });
  }) as typeof fetch;
  const settings = {
    ...managedGeminiSettings({
      GEMINI_API_KEY: "key",
      GEMINI_SMOOTH_RPM: "false",
    }),
    concurrency: 20,
  };
  const one = new GeminiScheduler(
      new RedisQuotaStore("https://redis.test", "secret", "shared", fetcher),
      settings,
    ),
    two = new GeminiScheduler(
      new RedisQuotaStore("https://redis.test", "secret", "shared", fetcher),
      settings,
    );
  const requests = Array.from({ length: 16 }, (_, i) => ({
    scheduler: i % 2 ? one : two,
    id: `redis-${i}`,
  }));
  await Promise.all(
    requests.map(async (request) => {
      await request.scheduler.enqueue(request.id);
    }),
  );
  const results = await Promise.all(
    requests.map((request) =>
      request.scheduler.tryReserve(request.id, [route], 10),
    ),
  );
  assert.ok(results.filter((result) => result.ticket).length <= 12);
  assert.equal(
    (await one.snapshot([route])).models[0].rpm,
    results.filter((result) => result.ticket).length,
  );
  const unavailable = new RedisQuotaStore(
    "https://redis.test",
    "secret",
    "shared",
    (async () => {
      throw new Error("private connection");
    }) as typeof fetch,
  );
  await assert.rejects(
    unavailable.read(),
    /capacity tracking is temporarily unavailable/,
  );
});
const reply = (text: string) =>
  Object.assign(new GenerateContentResponse(), {
    candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
    usageMetadata: { totalTokenCount: 30 },
  });
function mockClient(
  run: (input: GenerateContentParameters) => Promise<GenerateContentResponse>,
): GeminiClient {
  return {
    models: {
      generateContent: run,
      generateContentStream: async (input) => {
        const result = await run(input);
        return (async function* () {
          yield result;
        })();
      },
    },
  };
}
test("model failover between tool rounds preserves verified results and never repeats execution", async () => {
  const f = fixture();
  let rounds = 0,
    executions = 0,
    bridged: unknown;
  const tool = {
    slug: "GMAIL_GET_MESSAGES",
    name: "Get messages",
    toolkit: "gmail",
    description: "Read",
    version: "1",
    inputParameters: { type: "object", properties: {} },
  };
  const tools = createChatTools(
    {
      catalog: async () => [
        {
          slug: "gmail",
          name: "Gmail",
          description: "Mail",
          logo: "",
          tools: 1,
          noAuth: false,
          categories: [],
        },
      ],
      connected: async () => ["gmail"],
      discover: async () => [tool],
      describe: async () => tool,
      execute: async () => {
        executions++;
        return { successful: true, data: { subject: "Verified message" } };
      },
    },
    () => {},
  );
  const calls = [
    { name: "discover_app_tools", args: { query: "messages" } },
    { name: "get_app_tool_schema", args: { tool: tool.slug } },
    {
      name: "execute_app_tool",
      args: { tool: tool.slug, argumentsJson: "{}" },
    },
  ];
  const primary = mockClient(async () => {
    const call = calls[rounds++];
    if (!call)
      throw Object.assign(new Error("daily requestsperday quota"), {
        status: 429,
      });
    return Object.assign(new GenerateContentResponse(), {
      candidates: [
        {
          content: {
            parts: [
              { functionCall: call, thoughtSignature: "old-model-signature" },
            ],
          },
          finishReason: "STOP",
        },
      ],
      usageMetadata: { totalTokenCount: 100 },
    });
  });
  const backup = mockClient(async (input) => {
    bridged = input.contents;
    return reply("Verified message retrieved.");
  });
  const router = createManagedGemini(f.scheduler, [
    { ...route, client: primary },
    { ...route, model: second, client: backup },
  ]);
  const result = await generateToolChat({
    client: router.client,
    model: first,
    contents: [{ role: "user", parts: [{ text: "Read mail" }] }],
    systemInstruction: "Use actual data",
    tools,
    emit: () => {},
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(executions, 1);
  assert.equal(router.model, second);
  assert.equal(result.receipts.length, 1);
  assert.ok(JSON.stringify(bridged).includes("Verified message"));
  assert.ok(!JSON.stringify(bridged).includes("old-model-signature"));
  const usage = await f.scheduler.snapshot([
    route,
    { ...route, model: second },
  ]);
  assert.equal(
    usage.models.reduce((sum, model) => sum + model.requestsToday, 0),
    5,
  );
  assert.ok(usage.events.some((event) => event.type === "fallback"));
  f.database.close();
});
test("TPM input estimates include tools/output and trimming retains the current question and ledger", () => {
  const input: GenerateContentParameters = {
    model: first,
    contents: [
      { role: "user", parts: [{ text: "older".repeat(15000) }] },
      { role: "model", parts: [{ text: "answer" }] },
      { role: "user", parts: [{ text: "CURRENT QUESTION" }] },
      {
        role: "user",
        parts: [
          {
            functionResponse: {
              name: "actual_tool",
              response: {
                records: [{ name: "REAL RESULT", body: "x".repeat(10000) }],
              },
            },
          },
        ],
      },
    ],
    config: {
      systemInstruction: "keep instructions",
      maxOutputTokens: 2048,
      tools: [
        {
          functionDeclarations: [{ name: "real_tool", description: "Details" }],
        },
      ],
    },
  };
  const trimmed = trimGeminiRequest(input);
  assert.ok(!JSON.stringify(trimmed.contents).includes("olderolder"));
  assert.ok(JSON.stringify(trimmed).includes("CURRENT QUESTION"));
  assert.ok(JSON.stringify(trimmed).includes("REAL RESULT"));
  assert.ok(estimatedTokens(trimmed) > 2048);
});

test("quota storage and usage snapshots never serialize SDK clients or API secrets", async () => {
  const f = fixture();
  const client = Object.assign(
    mockClient(async () => reply("ok")),
    { apiKey: "NEVER_PERSIST_THIS_KEY" },
  );
  const router = createManagedGemini(f.scheduler, [{ ...route, client }]);
  await router.client.models.generateContent({
    model: first,
    contents: "Hello",
  });
  const stored = JSON.stringify(await f.store.read());
  const snapshot = JSON.stringify(await f.scheduler.snapshot([route]));
  assert.ok(!stored.includes("NEVER_PERSIST_THIS_KEY"));
  assert.ok(!stored.includes('"client"'));
  assert.ok(!snapshot.includes("NEVER_PERSIST_THIS_KEY"));
  f.database.close();
});

test("separate Node processes cannot oversubscribe the same persistent quota file", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const directory = mkdtempSync(path.join(tmpdir(), "gemini-workers-")),
    file = path.join(directory, "quota.db");
  try {
    const run = promisify(execFile);
    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        run(
          process.execPath,
          ["--import", "tsx", "tests/support/gemini-quota-worker.ts", file],
          { timeout: 20000 },
        ),
      ),
    );
    assert.equal(
      results.reduce(
        (sum, result) => sum + JSON.parse(result.stdout).admitted,
        0,
      ),
      12,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("default smoothing spaces a 12-RPM route by five seconds without spending lower-tier quota", async () => {
  const f = fixture({ smooth: true });
  const ticket = (await attempt(f)).ticket!;
  await f.scheduler.finish(ticket, 10);
  const result = await attempt(f, [route, { ...route, model: second }]);
  assert.equal(result.ticket, undefined);
  assert.equal(result.waitMs, 5000);
  f.advance(5000);
  assert.ok((await attempt(f)).ticket);
  f.database.close();
});

test("duplicate legacy key mappings merge safely and conflicting declarations are rejected", () => {
  const settings = managedGeminiSettings({
    GEMINI_API_KEY_1: "same",
    GEMINI_API_KEY: "same",
    GEMINI_API_KEY_PROJECT: "12345",
  });
  assert.equal(settings.keys.length, 1);
  assert.equal(settings.keys[0].project, "12345");
  assert.throws(
    () =>
      managedGeminiSettings({
        GEMINI_API_KEY_1: "same",
        GEMINI_API_KEY: "same",
        GEMINI_API_KEY_PROJECT: "12345",
        GEMINI_API_KEY_1_PROJECT: "67890",
      }),
    /conflicting project/,
  );
});
test("invalid primary credentials rotate to a valid key without multiplying project quota", async () => {
  const f = fixture();
  let failures = 0,
    successes = 0;
  const primary = mockClient(async () => {
    failures++;
    throw Object.assign(new Error("API_KEY_INVALID: API key not valid"), {
      status: 400,
    });
  });
  const backup = mockClient(async () => {
    successes++;
    return reply("OK");
  });
  const router = createManagedGemini(f.scheduler, [
    { ...route, client: primary },
    { ...route, key: "backup-key", client: backup },
  ]);
  await router.client.models.generateContent({ model: first, contents: "Hi" });
  assert.equal(failures, 1);
  assert.equal(successes, 1);
  const snapshot = await f.scheduler.snapshot([
    route,
    { ...route, key: "backup-key" },
  ]);
  assert.equal(snapshot.models.length, 1);
  assert.equal(snapshot.models[0].requestsToday, 2);
  f.database.close();
});

test("all temporarily unavailable models return capacity after bounded, spaced retries", async () => {
  const f = fixture();
  const calls: { model: string; at: number }[] = [];
  const provider = mockClient(async (input) => {
    calls.push({ model: input.model, at: f.now });
    throw Object.assign(new Error("Provider temporarily unavailable"), {
      status: 503,
    });
  });
  const router = createManagedGemini(f.scheduler, [
    { ...route, client: provider },
    { ...route, model: second, client: provider },
  ]);
  await assert.rejects(
    router.client.models.generateContent({ model: first, contents: "Hello" }),
    /capacity is temporarily unavailable/,
  );
  assert.equal(calls.length, 4);
  for (const model of [first, second]) {
    const attempts = calls.filter((call) => call.model === model);
    assert.equal(attempts.length, 2);
    assert.ok(attempts[1].at - attempts[0].at >= 1500);
  }
  assert.ok(f.waits.length > 0);
  assert.equal((await f.scheduler.snapshot([route])).queued, 0);
  f.database.close();
});
test("managed streaming never replays partial output or leaves an inference lease active", async () => {
  const f = fixture();
  let backupCalls = 0;
  const provider: GeminiClient = {
    models: {
      generateContent: async () => reply("unused"),
      generateContentStream: async () => {
        return (async function* () {
          yield reply("partial");
          throw Object.assign(new Error("Interrupted"), { status: 503 });
        })();
      },
    },
  };
  const backup = mockClient(async () => {
    backupCalls++;
    return reply("duplicate");
  });
  const router = createManagedGemini(f.scheduler, [
    { ...route, client: provider },
    { ...route, model: second, client: backup },
  ]);
  const received: string[] = [];
  await assert.rejects(async () => {
    for await (const chunk of await router.client.models.generateContentStream({
      model: first,
      contents: "Hello",
    }))
      received.push(chunk.text || "");
  });
  assert.deepEqual(received, ["partial"]);
  assert.equal(backupCalls, 0);
  assert.ok(
    Object.values((await f.store.read()).buckets)
      .flatMap((bucket) => bucket.calls)
      .every((call) => !call.active),
  );
  f.database.close();
});

test("a stalled connection is aborted and fresh connections are tried before retrying it", async () => {
  const f = fixture({ timeoutMs: 20 });
  const calls: string[] = [];
  let attemptSignal: AbortSignal | undefined;
  const stalled: GeminiClient = {
    models: {
      generateContent: async () => new Promise(() => {}),
      generateContentStream: async (input) => {
        calls.push(input.model);
        attemptSignal = input.config?.abortSignal;
        return (async function* () {
          await new Promise<void>(() => {});
          yield reply("unreachable");
        })();
      },
    },
  };
  const backup = mockClient(async (input) => {
    calls.push(input.model);
    return reply("Recovered reply");
  });
  const router = createManagedGemini(f.scheduler, [
    { ...route, client: stalled },
    { ...route, project: "other-project", key: "other-key", client: stalled },
    { ...route, model: second, client: backup },
  ]);
  const keepAlive = setTimeout(() => {}, 2000);
  try {
    let text = "";
    for await (const chunk of await router.client.models.generateContentStream({
      model: first,
      contents: "Hello",
    }))
      text += chunk.text || "";
    assert.equal(text, "Recovered reply");
    assert.deepEqual(calls, [first, first, second]);
    assert.equal(attemptSignal?.aborted, true);
    assert.ok(
      Object.values((await f.store.read()).buckets)
        .flatMap((bucket) => bucket.calls)
        .every((call) => !call.active),
    );
  } finally {
    clearTimeout(keepAlive);
    f.database.close();
  }
});

test("chat defaults to Flash Lite and key preference preserves credential identity and project accounting", () => {
  const settings = managedGeminiSettings({
    GEMINI_API_KEY_1: "key-a",
    GEMINI_API_KEY_1_PROJECT: "111",
    GEMINI_API_KEY_2: "key-b",
    GEMINI_API_KEY_2_PROJECT: "222",
    GEMINI_KEY_PRIORITY: "2,1",
  });
  assert.equal(settings.models[0], "gemini-3.1-flash-lite");
  assert.deepEqual(
    settings.keys.map((key) => [key.label, key.project]),
    [
      ["Key 2", "222"],
      ["Key 1", "111"],
    ],
  );
  for (const priority of ["0", "3", "2,2", "invalid"])
    assert.throws(
      () =>
        managedGeminiSettings({
          GEMINI_API_KEY_1: "key-a",
          GEMINI_API_KEY_2: "key-b",
          GEMINI_KEY_PRIORITY: priority,
        }),
      /GEMINI_KEY_PRIORITY/,
    );
});

test("a project failure does not bypass a healthy connection for the same preferred model", async () => {
  const f = fixture();
  const calls: string[] = [];
  const failed = mockClient(async () => {
    calls.push("failed");
    throw Object.assign(new Error("High demand"), { status: 503 });
  });
  const healthy = mockClient(async () => {
    calls.push("healthy");
    return reply("Fast reply");
  });
  const slowModel = mockClient(async () => {
    calls.push("other-model");
    return reply("Slow reply");
  });
  const router = createManagedGemini(f.scheduler, [
    { ...route, client: failed },
    { ...route, project: "healthy-project", key: "other-key", client: healthy },
    { ...route, model: second, client: slowModel },
  ]);
  try {
    const response = await router.client.models.generateContent({
      model: first,
      contents: "Hello",
    });
    assert.equal(response.text, "Fast reply");
    assert.deepEqual(calls, ["failed", "healthy"]);
  } finally {
    f.database.close();
  }
});
