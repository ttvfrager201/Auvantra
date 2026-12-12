import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { openRouterGateway } from "../src/lib/openrouter";
import { generateStructured } from "../src/lib/structured-generation";
import { WorkflowStore } from "../src/lib/workflows/store";
import { tick, type WorkflowServices } from "../src/lib/workflows/engine";
import { stepSchema, type Step } from "../src/lib/workflows/schema";
import { executeInOrder } from "../src/lib/execution-order";
import { verifyBatchResult } from "../src/lib/batch/capabilities";
import { constructArguments } from "../src/lib/argument-construction";
import { recoveryDecision } from "../src/lib/execution-recovery";
import { executionDiagnostic } from "../src/lib/execution-diagnostic";
import { modelCost } from "../src/lib/provider-costs";

const user = {
  id: crypto.randomUUID(),
  orgId: crypto.randomUUID(),
  role: "owner" as const,
  name: "Test",
  email: "",
};
const employeeId = crypto.randomUUID();
const step = (
  toolkit: string,
  tool: string,
  args: Record<string, unknown> = {},
) =>
  stepSchema.parse({
    toolkit,
    tool,
    employeeId,
    arguments: args,
    name: tool,
    instruction: "Perform requested operation",
  });
const local = (operation: string, input: unknown, path = "", value?: string) =>
  stepSchema.parse({
    ...step("analysis", "PROCESS"),
    processing: { operation, input, path, value },
  });
const ref = (path: string) => ({ $ref: path });
function fixture(
  steps: Step[],
  execute: WorkflowServices["execute"],
  settings: Record<string, unknown> = {},
) {
  const database = new DatabaseSync(":memory:");
  database.exec(
    "CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE organizations(id TEXT PRIMARY KEY);",
  );
  database.prepare("INSERT INTO users VALUES(?)").run(user.id);
  database.prepare("INSERT INTO organizations VALUES(?)").run(user.orgId);
  let now = Date.parse("2026-12-01T10:00:00Z");
  const store = new WorkflowStore(database, () => now);
  const saved = store.save(user, {
    name: "Acceptance scenario",
    trigger: "manual",
    employeeId,
    steps,
    ...settings,
  });
  store.state(user, saved.id, "active");
  const run = store.enqueue(user, saved.id, "acceptance");
  const services: WorkflowServices = {
    identity: async () => user,
    employee: async () => {},
    authorize: async () => {},
    checkIntent: async () => ({
      category: "ALLOWED",
      reasonCode: "mock",
      message: "authorized fixture",
    }),
    prepare: async (_u, s) => ({
      tool: s.tool!,
      toolkit: s.toolkit,
      args: s.arguments,
      accountId: s.toolkit,
      version: "mock-v1",
      approval: false,
      write: s.tool!.includes("CREATE"),
    }),
    execute,
  };
  const state = () =>
    database.prepare("SELECT * FROM wf_runs WHERE id=?").get(run.id)!;
  const approve = () => {
    const row = database
      .prepare(
        "SELECT id FROM wf_approvals WHERE run_id=? AND status='pending'",
      )
      .get(run.id);
    assert.ok(row);
    store.decide(user, String(row.id), true);
  };
  const drain = async () => {
    for (let i = 0; i < 65; i++) {
      if (state().status === "waiting_approval") approve();
      if (!(await tick(store, services))) break;
    }
    assert.equal(state().status, "completed", String(state().error));
    return store.outputs(run);
  };
  return {
    database,
    store,
    run,
    saved,
    services,
    state,
    approve,
    drain,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
test("OpenRouter assembles fragmented native tool calls and settles cached and reasoning usage", async () => {
  const settled: number[] = [];
  const events = [
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "abc",
                function: { name: "FETCH", arguments: '{"limit":' },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [
        {
          delta: { tool_calls: [{ index: 0, function: { arguments: "5}" } }] },
          finish_reason: "tool_calls",
        },
      ],
    },
    {
      id: "gen-mock",
      model: "anthropic/claude-haiku-4.5",
      provider: "Anthropic",
      choices: [],
      usage: {
        prompt_tokens: 30,
        completion_tokens: 9,
        total_tokens: 39,
        cost: 0.00004,
        prompt_tokens_details: { cached_tokens: 14 },
        completion_tokens_details: { reasoning_tokens: 4 },
      },
    },
  ];
  const router = openRouterGateway(
    { OPENROUTER_API_KEY: "fixture" },
    async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, "anthropic/claude-haiku-4.5");
      assert.equal(body.tools[0].function.name, "FETCH");
      return new Response(
        events.map((e) => "data: " + JSON.stringify(e) + "\r\n\r\n").join("") +
          "data: [DONE]\n\n",
      );
    },
    async () => async (cost) => {
      settled.push(cost);
    },
  );
  const stream = await router.client.models.generateContentStream({
    model: router.model,
    contents: "latest",
    config: {
      tools: [
        {
          functionDeclarations: [
            { name: "FETCH", parametersJsonSchema: { type: "object" } },
          ],
        },
      ],
    },
  });
  const chunks = await Array.fromAsync(stream);
  const last = chunks.at(-1)!;
  assert.deepEqual(
    last.candidates?.[0].content?.parts?.[0].functionCall?.args,
    { limit: 5 },
  );
  assert.equal(last.usageMetadata?.cachedContentTokenCount, 14);
  assert.equal(modelCost(router.model, last.usageMetadata!).output, 9);
  assert.deepEqual(settled, [0.00004]);
});
test("invalid reasoning output escalates once with the verified evidence and both attempts metered", async () => {
  const models: string[] = [];
  let usageCount = 0;
  const router = openRouterGateway(
    { OPENROUTER_API_KEY: "fixture" },
    async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      models.push(body.model);
      assert.match(JSON.stringify(body.messages), /receipt-123/);
      return Response.json({
        choices: [
          {
            message: { content: models.length === 1 ? "{}" : '{"total":15}' },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 5,
          total_tokens: 15,
          cost: 0.0001,
        },
      });
    },
    async () => async () => {},
  );
  const result = await generateStructured({
    client: router.client,
    request: { model: router.model, contents: "receipt-123" },
    schema: z.object({ total: z.number() }),
    signal: AbortSignal.timeout(1000),
    onUsage: () => {
      usageCount++;
    },
  });
  assert.equal(result.total, 15);
  assert.equal(usageCount, 2);
  assert.deepEqual(models, [
    "anthropic/claude-haiku-4.5",
    "anthropic/claude-sonnet-4.6",
  ]);
});
test("interrupted stream cannot dispatch a partial write or replay transport", async () => {
  let requests = 0;
  const router = openRouterGateway(
    { OPENROUTER_API_KEY: "fixture" },
    async () => {
      requests++;
      return new Response(
        'data: {"choices":[{"delta":{"tool_calls":[{"id":"x","function":{"name":"CREATE","arguments":"{}"}}]}}]}\n\n',
      );
    },
    async () => async () => {},
  );
  const stream = await router.client.models.generateContentStream({
    model: router.model,
    contents: "create",
  });
  await assert.rejects(Array.fromAsync(stream), /Interrupted/);
  assert.equal(requests, 1);
});
test("bounded independent reads preserve order and wait before a write", async () => {
  let active = 0,
    peak = 0;
  const result = await executeInOrder(
    ["a", "b", "c", "write", "d"],
    (x) => (x === "write" ? undefined : x),
    async (x) => {
      if (x === "write") assert.equal(active, 0);
      peak = Math.max(peak, ++active);
      await delay(2);
      active--;
      return x;
    },
    AbortSignal.timeout(1000),
  );
  assert.deepEqual(result, ["a", "b", "c", "write", "d"]);
  assert.equal(peak, 3);
});
test("five latest emails pass verified bodies into one semantic summary", async () => {
  const inbox = Array.from({ length: 9 }, (_, i) => ({
    id: String(i),
    body: "Invoice update " + i,
    date: i,
  }));
  const f = fixture(
    [
      step("gmail", "LIST", { limit: 5, order: "desc" }),
      stepSchema.parse({
        ...step("gmail", "SUMMARY"),
        processing: {
          operation: "semantic",
          input: ref("steps.0.data"),
          outputSchema: { type: "array", items: { type: "string" } },
        },
      }),
    ],
    async (_u, a) => {
      assert.equal(a.args.order, "desc");
      return {
        successful: true,
        data: inbox.toReversed().slice(0, Number(a.args.limit)),
      };
    },
    { purpose: "Summarize the latest five emails" },
  );
  f.services.process = async (_step, input) =>
    (input as typeof inbox).map((row) => row.body);
  const outputs = await f.drain();
  assert.deepEqual(
    outputs[1].output.data,
    inbox
      .toReversed()
      .slice(0, 5)
      .map((r) => r.body),
  );
});
test("twenty Monday records resume after distinct approvals with no duplicate writes", async () => {
  const names = new Set<string>();
  const board = "board-fixture";
  const f = fixture(
    Array.from({ length: 20 }, (_, i) =>
      step("monday", "MONDAY_CREATE_ITEM", {
        board_id: board,
        item_name: "Employee" + (i + 1),
      }),
    ),
    async (_u, a) => {
      assert.equal(a.args.board_id, board);
      assert.ok(!names.has(String(a.args.item_name)));
      names.add(String(a.args.item_name));
      return { successful: true, data: { id: String(names.size) } };
    },
  );
  await tick(f.store, f.services);
  assert.equal(names.size, 0);
  assert.equal(f.state().status, "waiting_approval");
  await f.drain();
  assert.equal(names.size, 20);
  assert.equal(await tick(f.store, f.services), false);
});
test("Zoho balances and a three-app handoff use typed verified references", async () => {
  const rows = [
    { status: "overdue", balance: 7 },
    { status: "paid", balance: 30 },
    { status: "overdue", balance: 8 },
  ];
  const f = fixture(
    [
      step("zohobooks", "LIST"),
      local("filter", ref("steps.0.data"), "status", "overdue"),
      local("sum", ref("steps.1.data"), "balance"),
      step("sheets", "CREATE_ROW", { value: ref("steps.2.data") }),
      step("tasks", "CREATE_TASK", { row: ref("steps.3.data.id") }),
    ],
    async (_u, a) => {
      if (a.toolkit === "zohobooks") return { successful: true, data: rows };
      if (a.toolkit === "sheets") {
        assert.equal(a.args.value, 15);
        return { successful: true, data: { id: "row-1" } };
      }
      assert.equal(a.args.row, "row-1");
      return { successful: true, data: { id: "task-1" } };
    },
  );
  const outputs = await f.drain();
  assert.equal(outputs[2].output.data, 15);
});
test("daily schedule coalesces during an approval and resumes after worker lease expiry", async () => {
  let writes = 0;
  const f = fixture(
    [step("custom", "CREATE")],
    async () => ({ successful: true, data: { id: ++writes } }),
    {
      trigger: "scheduled",
      schedule: { kind: "daily", timezone: "America/New_York", hour: 9 },
    },
  );
  const lease = f.store.claim();
  assert.ok(lease);
  f.advance(125000);
  await tick(f.store, f.services);
  assert.equal(f.state().status, "waiting_approval");
  f.advance(5 * 3600000);
  f.store.schedule();
  assert.equal(
    f.database.prepare("SELECT count(*) n FROM wf_runs").get()?.n,
    1,
  );
  await f.drain();
  assert.equal(writes, 1);
});
test("expired access stops execution and rejected parameters are repaired before dispatch", async () => {
  const diagnostic = executionDiagnostic({
    status: 401,
    message: "invalid_grant",
  });
  assert.equal(
    recoveryDecision({
      diagnostic,
      write: false,
      dispatched: false,
      consecutiveFailures: 0,
      matchingFailures: 0,
    }).kind,
    "stop",
  );
  let repairs = 0;
  assert.deepEqual(
    await constructArguments({
      json: '{"limit":"5"}',
      schema: { type: "object", properties: { limit: { type: "integer" } } },
      validate: () => {},
      repair: async () => {
        repairs++;
        return '{"limit":5}';
      },
    }),
    { limit: 5 },
  );
  assert.equal(repairs, 1);
});
test("partial batch receipts keep confirmed and uncertain items out of automatic retry", () => {
  const results = verifyBatchResult(
    {
      strategy: "NATIVE_BATCH",
      itemsField: "items",
      resultsPath: ["items"],
      indexField: "index",
      idField: "id",
      statusField: "ok",
      statusType: "boolean",
      maxItems: 20,
      fingerprint: "fixture",
    },
    3,
    {
      items: [
        { index: 0, ok: true, id: "abc" },
        { index: 1, ok: false },
      ],
    },
  );
  assert.deepEqual(
    results.map((r) => r.state),
    ["confirmed", "failed", "unknown"],
  );
  assert.ok(results.every((r) => !r.retryEligible));
});

test("spreadsheet records retain numeric values through projection and aggregation", async () => {
  const rows = [{ hours: 4 }, { hours: 8 }, { hours: 6 }];
  const f = fixture(
    [
      step("sheets", "READ_ROWS", { range: "A2:A4" }),
      local("map", ref("steps.0.data"), "hours"),
      local("sum", ref("steps.1.data")),
    ],
    async (_u, a) => {
      assert.equal(a.args.range, "A2:A4");
      return { successful: true, data: rows };
    },
  );
  const results = await f.drain();
  assert.deepEqual(results[1].output.data, [4, 8, 6]);
  assert.equal(results[2].output.data, 18);
});
test("pre-cancelled work makes no spending reservation or network request", async () => {
  const router = openRouterGateway(
    { OPENROUTER_API_KEY: "fixture" },
    async () => {
      assert.fail("unexpected fetch");
    },
    async () => {
      assert.fail("unexpected reservation");
    },
  );
  await assert.rejects(
    router.client.models.generateContent({
      model: router.model,
      contents: "read",
      config: { abortSignal: AbortSignal.abort() },
    }),
    { name: "AbortError" },
  );
});
