import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createChatTools, type AppToolDefinition } from "../src/lib/chat-tools";
import {
  generateToolChat,
  type ChatGenerationState,
} from "../src/lib/chat-generation";
import { ChatToolCache } from "../src/lib/chat-tool-cache";
import { ChatContinuationStore } from "../src/lib/chat-continuation-store";
import { compactChatEvidence } from "../src/lib/chat-tool-context";
import type { GeminiClient } from "../src/lib/gemini-routing";
const definition: AppToolDefinition = {
  slug: "SHOPIFY_GET_ORDERS",
  name: "Get orders",
  toolkit: "shopify",
  description: "Read recent orders",
  version: "20261101",
  inputParameters: {
    type: "object",
    properties: { limit: { type: "integer" }, status: { type: "string" } },
  },
};
function fixture(failure = false) {
  let executions = 0,
    preparations = 0;
  const tools = createChatTools(
    {
      catalog: async () => [],
      connected: async () => ["shopify"],
      discover: async () => [definition],
      describe: async () => definition,
      prepare: async () => {
        preparations++;
        return { connected: ["shopify"], definitions: [definition] };
      },
      execute: async () => {
        executions++;
        return failure
          ? { successful: false, error: "Provider rejected the request" }
          : {
              successful: true,
              data: {
                orders: [
                  {
                    id: "order-1",
                    financial_status: "paid",
                    created_at: "2026-11-02T12:00:00Z",
                    total_price: "25.00",
                  },
                ],
              },
            };
      },
    },
    () => {},
  );
  return {
    tools,
    get executions() {
      return executions;
    },
    get preparations() {
      return preparations;
    },
  };
}
function client(responses: unknown[], seen: unknown[] = []): GeminiClient {
  return {
    models: {
      generateContentStream: async (input: unknown) => {
        seen.push(structuredClone(input));
        const chunk = responses.shift();
        return (async function* () {
          if (chunk) yield chunk;
        })();
      },
    },
  } as unknown as GeminiClient;
}
const call = {
  candidates: [
    {
      finishReason: "STOP",
      content: {
        parts: [
          { functionCall: { name: definition.slug, args: { limit: 5 } } },
        ],
      },
    },
  ],
};
const answer = {
  candidates: [
    {
      finishReason: "STOP",
      content: { parts: [{ text: "One paid order for $25 was returned." }] },
    },
  ],
};
test("sale check executes a verified prepared read in two Gemini requests without discovery rounds", async () => {
  const f = fixture(),
    seen: unknown[] = [];
  const result = await generateToolChat({
    client: client([call, answer], seen),
    model: "gemini-test",
    contents: [{ role: "user", parts: [{ text: "Check if I got a sale" }] }],
    systemInstruction: "Use evidence.",
    tools: f.tools,
    emit: () => {},
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(f.executions, 1);
  assert.equal(f.preparations, 1);
  assert.equal(result.metrics.modelRequests, 2);
  assert.equal(result.metrics.executionRounds, 1);
  assert.equal(result.metrics.preparationRounds, 0);
  const followup = JSON.stringify(seen[1]);
  assert.ok(followup.includes("order-1"));
  assert.ok(followup.includes("financial_status"));
  assert.ok(followup.includes("2026-11-02"));
});
test("equivalent failed executions and reordered discoveries do not call providers twice", async () => {
  const f = fixture(true);
  await f.tools.prepare("sale");
  await f.tools.run("execute_app_tool", {
    tool: definition.slug,
    argumentsJson: '{"limit":5,"status":"paid"}',
  });
  const repeated = await f.tools.run(definition.slug, {
    status: "paid",
    limit: 5,
  });
  assert.equal(f.executions, 1);
  assert.equal(repeated.reusedObservation, true);
  let discoveries = 0;
  const tools = createChatTools(
    {
      catalog: async () => [],
      connected: async () => ["shopify"],
      discover: async () => {
        discoveries++;
        return [definition];
      },
    },
    () => {},
  );
  await tools.run("discover_app_tools", {
    toolkit: "shopify",
    query: "orders sales",
  });
  await tools.run("discover_app_tools", {
    toolkit: "shopify",
    query: " SALES   orders ",
  });
  assert.equal(discoveries, 1);
});
test("metadata cache isolates identities and invalidates schemas on authorization fingerprint change", async () => {
  const cache = new ChatToolCache();
  let loads = 0;
  const load = async () => ({ version: ++loads });
  const first = cache.scope("org:user:employee", "account-a:read");
  await cache.get(first, "schema", load);
  await cache.get(first, "schema", load);
  assert.equal(loads, 1);
  await cache.get(
    cache.scope("org:other:employee", "account-a:read"),
    "schema",
    load,
  );
  assert.equal(loads, 2);
  await cache.get(
    cache.scope("org:user:employee", "account-a:block"),
    "schema",
    load,
  );
  assert.equal(loads, 3);
  await cache.get(
    cache.scope("org:user:employee", "account-b:read"),
    "schema",
    load,
  );
  assert.equal(loads, 4);
});
test("durable checkpoint resumes with prior evidence and does not redispatch a completed read", async () => {
  const f = fixture();
  let state: ChatGenerationState | undefined;
  const first = await generateToolChat({
    client: client([call, answer]),
    model: "gemini-test",
    contents: [{ role: "user", parts: [{ text: "Check if I got a sale" }] }],
    systemInstruction: "Use evidence.",
    tools: f.tools,
    emit: () => {},
    signal: AbortSignal.timeout(5000),
    yieldAfterMs: 0,
    checkpoint: async (s) => {
      state = structuredClone(s);
    },
  });
  assert.equal(first.deferred, true);
  assert.ok(state);
  // Persist through a new store instance, as a restarted process would.
  const database = new DatabaseSync(":memory:");
  const store = new ChatContinuationStore(database);
  const viewer = {
    id: "user",
    orgId: "org",
    role: "owner" as const,
    name: "Owner",
    email: "",
  };
  store.save({
    viewer,
    agentId: "employee",
    conversationId: "conversation",
    requestId: "request",
    state: state!,
  });
  store.transition(viewer, "conversation", "request", "queued");
  assert.equal(
    store.status({ ...viewer, id: "other" }, "conversation"),
    undefined,
  );
  const claimed = new ChatContinuationStore(database).claim()!;
  assert.equal(store.claim(), undefined);
  let saved: ChatGenerationState | undefined;
  const resumed = await generateToolChat({
    client: client([call, answer]),
    model: "gemini-test",
    contents: [],
    systemInstruction: "",
    tools: f.tools,
    emit: () => {},
    signal: AbortSignal.timeout(5000),
    resume: claimed.state,
    checkpoint: async (s) => {
      saved = structuredClone(s);
    },
  });
  assert.equal(resumed.deferred, false);
  assert.equal(f.executions, 1);
  assert.ok(saved?.tools?.memo.length);
  const next = fixture();
  next.tools.restore(saved!.tools!);
  await next.tools.prepare("sale");
  await next.tools.run(definition.slug, { limit: 5 });
  assert.equal(next.executions, 0);
  store.transition(viewer, "conversation", "request", "cancelled");
  store.save({ ...claimed, state: saved! });
  assert.equal(store.status(viewer, "conversation"), undefined);
});
test("bounded working evidence preserves IDs, timestamps and explicit partial scope", () => {
  const result = compactChatEvidence({
    successful: true,
    data: {
      items: Array.from({ length: 20 }, (_, i) => ({
        id: String(i),
        updated_at: "2026-11-02",
        text: "x".repeat(5000),
      })),
      next_cursor: "next",
    },
  });
  assert.equal(result.contextPartial, true);
  assert.ok(JSON.stringify(result).includes("next_cursor"));
  assert.ok(JSON.stringify(result).includes("updated_at"));
  assert.ok(!JSON.stringify(result).includes('"id":"19"'));
});

test("greetings and product explanations use one model call without Composio preparation", async () => {
  for (const question of [
    "hey.",
    "What can you do?",
    "Explain my AI employees.",
  ]) {
    const f = fixture();
    const result = await generateToolChat({
      client: client([answer]),
      model: "gemini-test",
      contents: [{ role: "user", parts: [{ text: question }] }],
      systemInstruction: "Help the customer.",
      tools: f.tools,
      emit: () => {},
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(f.preparations, 0);
    assert.equal(f.executions, 0);
    assert.equal(result.metrics.modelRequests, 1);
  }
});

test("restored read observations are invalidated when the connected account permission fingerprint changes", async () => {
  let key = "account-a:read",
    calls = 0;
  const services = {
    catalog: async () => [],
    connected: async () => ["shopify"],
    discover: async () => [definition],
    describe: async () => definition,
    prepare: async () => ({
      connected: ["shopify"],
      definitions: [definition],
      authorizationKey: key,
    }),
    execute: async () => {
      calls++;
      return { successful: true, accountId: key, data: { orders: [] } };
    },
  };
  const first = createChatTools(services, () => {});
  await first.prepare("Check orders");
  await first.run(definition.slug, { limit: 5 });
  const resumed = createChatTools(services, () => {});
  resumed.restore(first.snapshot());
  await resumed.prepare("Check orders");
  await resumed.run(definition.slug, { limit: 5 });
  assert.equal(calls, 1);
  key = "account-b:read";
  await resumed.prepare("Check orders");
  await resumed.run(definition.slug, { limit: 5 });
  assert.equal(calls, 2);
});

test("usage attributes provider-reported model versions after managed route failover", async () => {
  let observed = "";
  await generateToolChat({
    client: client([
      {
        ...answer,
        modelVersion: "gemini-actual-route",
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 5,
          totalTokenCount: 15,
        },
      },
    ]),
    model: "gemini-configured-route",
    contents: [{ role: "user", parts: [{ text: "hey" }] }],
    systemInstruction: "Help",
    emit: () => {},
    signal: AbortSignal.timeout(5000),
    onModelUsage: async (_n, usage, model) => {
      assert.equal(usage.totalTokenCount, 15);
      observed = model;
    },
  });
  assert.equal(observed, "gemini-actual-route");
});

test("successful reads cannot make an unexecuted or failed write look completed", async () => {
  for (const awaiting of [true, false]) {
    const write = {
      ...definition,
      slug: "SHOPIFY_CREATE_RECORD",
      name: "Create record",
    };
    const tools = createChatTools(
      {
        catalog: async () => [],
        connected: async () => ["shopify"],
        discover: async () => [definition, write],
        describe: async (slug) => (slug === write.slug ? write : definition),
        prepare: async () => ({
          connected: ["shopify"],
          definitions: [definition, write],
        }),
        execute: async (tool) =>
          tool.slug === write.slug
            ? {
                successful: false,
                error: awaiting ? "Approval required" : "Write rejected",
                ...(awaiting
                  ? { approval: { token: "fixture", arguments: "{}" } }
                  : {}),
              }
            : { successful: true, data: { orders: [{ id: "source" }] } },
      },
      () => {},
    );
    const writeCall = {
      candidates: [
        {
          finishReason: "STOP",
          content: {
            parts: [{ functionCall: { name: write.slug, args: { limit: 5 } } }],
          },
        },
      ],
    };
    const falseSuccess = {
      candidates: [
        {
          finishReason: "STOP",
          content: {
            parts: [{ text: "I have created the record successfully." }],
          },
        },
      ],
    };
    const result = await generateToolChat({
      client: client([call, writeCall, falseSuccess]),
      model: "gemini-test",
      contents: [
        {
          role: "user",
          parts: [{ text: "Check orders then create the record" }],
        },
      ],
      systemInstruction: "Use evidence",
      tools,
      emit: () => {},
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(tools.verification().confirmed, 1);
    assert.equal(tools.verification().confirmedWrites, 0);
    assert.doesNotMatch(result.answer, /I have created/);
    assert.match(
      result.answer,
      awaiting ? /awaiting your approval/ : /incomplete/,
    );
  }
});
