import { test } from "node:test";
import assert from "node:assert/strict";
import { validateToolArguments } from "../src/lib/workflows/tool-contract";
import { observeToolResult } from "../src/lib/tool-observation";
import { createChatTools } from "../src/lib/chat-tools";
import { requiresSensitiveConfirmation } from "../src/lib/tool-approval";
import { executeOnce } from "../src/lib/app-executions";
import { DatabaseSync } from "node:sqlite";

test("exact schemas enforce nested inputs, conditional requirements and alternatives without mutation", () => {
  const schema = {
    type: "object",
    properties: {
      mode: { enum: ["email", "id"] },
      target: {
        type: "object",
        properties: {
          email: { type: "string", format: "email" },
          id: { type: "integer" },
        },
        additionalProperties: false,
      },
    },
    required: ["mode", "target"],
    if: { properties: { mode: { const: "email" } } },
    then: { properties: { target: { required: ["email"] } } },
    else: { properties: { target: { required: ["id"] } } },
  };
  assert.throws(
    () => validateToolArguments(schema, { mode: "email", target: { id: 1 } }),
    /email/,
  );
  assert.throws(
    () =>
      validateToolArguments(schema, {
        mode: "email",
        target: { email: "bad" },
      }),
    /format/,
  );
  assert.throws(
    () => validateToolArguments(schema, { mode: "id", target: { id: "1" } }),
    /integer/,
  );
  assert.throws(
    () =>
      validateToolArguments(schema, {
        mode: "id",
        target: { id: 1, guessed: true },
      }),
    /additional/,
  );
  const args = { mode: "email", target: { email: "a@example.com" } };
  validateToolArguments(schema, args);
  assert.deepEqual(args, { mode: "email", target: { email: "a@example.com" } });
  assert.throws(
    () =>
      validateToolArguments(
        { type: "object", oneOf: [{ required: ["a"] }, { required: ["b"] }] },
        {},
      ),
    /oneOf/,
  );
});

test("structural evidence distinguishes spreadsheet metadata, values, pagination and provider errors", () => {
  const metadata = observeToolResult({
    sheets: [
      {
        properties: {
          sheetId: 1,
          title: "Sales",
          gridProperties: { rowCount: 1000 },
        },
      },
    ],
  });
  assert.equal(metadata.collections[0].kind, "metadata");
  assert.equal(metadata.content.length, 0);
  const rows = observeToolResult({
    values: [
      ["customer", "total"],
      ["Alice", 10],
    ],
    next_page_token: "next",
  });
  assert.equal(rows.collections[0].kind, "records");
  assert.equal(rows.pagination["data.next_page_token"], "next");
  assert.deepEqual(observeToolResult({ error: "denied" }).errors, [
    "data.error",
  ]);
});

test("invalid equivalent actions return corrective constraints without dispatch", async () => {
  let calls = 0;
  const definition = {
    slug: "APP_READ_ROWS",
    name: "Read rows",
    description: "Read rows",
    toolkit: "app",
    version: "v1",
    inputParameters: {
      type: "object",
      properties: { range: { type: "string" } },
      required: ["range"],
    },
  };
  const tools = createChatTools(
    {
      catalog: async () => [],
      connected: async () => ["app"],
      discover: async () => [definition],
      describe: async () => definition,
      execute: async () => {
        calls++;
        return { successful: true };
      },
    },
    () => {},
  );
  await tools.run("discover_app_tools", { query: "rows" });
  await tools.run("get_app_tool_schema", { tool: definition.slug });
  const result = await tools.run(definition.slug, { guessed: "A1" });
  assert.equal(result.phase, "validation");
  assert.ok(result.correctiveConstraints);
  const repeated = await tools.run(definition.slug, { guessed: "A1" });
  assert.equal(repeated.reusedObservation, true);
  assert.equal(calls, 0);
});

test("durable receipts identify schema versions and reuse equivalent operations", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    let calls = 0;
    const identity = {
      organizationId: "org",
      userId: "user",
      conversationId: "conversation",
      requestId: "request",
      toolVersion: "v1",
    };
    const run = () => {
      calls++;
      return Promise.resolve({ successful: true, data: { id: "record" } });
    };
    const first = await executeOnce(
      database,
      identity,
      "APP_CREATE",
      { b: 2, a: 1 },
      run,
    );
    const again = await executeOnce(
      database,
      identity,
      "APP_CREATE",
      { a: 1, b: 2 },
      run,
    );
    assert.equal(again.receiptId, first.receiptId);
    assert.equal(calls, 1);
    const changed = await executeOnce(
      database,
      { ...identity, toolVersion: "v2" },
      "APP_CREATE",
      { a: 1, b: 2 },
      run,
    );
    assert.notEqual(changed.receiptId, first.receiptId);
  } finally {
    database.close();
  }
});

test("sensitive domain writes require confirmation even with broad account access", () => {
  for (const slug of [
    "GMAIL_SEND_EMAIL",
    "STRIPE_CREATE_PAYMENT",
    "HR_UPDATE_PAYROLL",
    "APP_DELETE_RECORD",
    "DRIVE_CREATE_PERMISSION",
    "APP_BATCH_UPDATE",
    "DRIVE_SHARE_FILE",
  ])
    assert.equal(requiresSensitiveConfirmation(slug), true, slug);
});

test("content objectives continue past a metadata-only response", async () => {
  const { generateToolChat } = await import("../src/lib/chat-generation");
  const definition = {
    slug: "APP_GET_SHEET",
    toolkit: "app",
    name: "Get sheet",
    description: "Read sheet",
    version: "v1",
    inputParameters: { type: "object", properties: {} },
  };
  let executions = 0;
  const tools = createChatTools(
    {
      catalog: async () => [],
      connected: async () => ["app"],
      discover: async () => [definition],
      prepare: async () => ({ connected: ["app"], definitions: [definition] }),
      execute: async () => {
        executions++;
        return {
          successful: true,
          data: { sheets: [{ properties: { title: "Sales" } }] },
        };
      },
    },
    () => {},
  );
  const chunks = [
    {
      candidates: [
        {
          content: {
            parts: [{ functionCall: { name: definition.slug, args: {} } }],
          },
        },
      ],
    },
    { candidates: [{ content: { parts: [{ text: "The rows are Sales." }] } }] },
    {
      candidates: [
        {
          content: {
            parts: [
              {
                text: "Only sheet metadata was available; row contents remain unchecked.",
              },
            ],
          },
        },
      ],
    },
  ];
  let requests = 0;
  const client = {
    models: {
      generateContentStream: async () => {
        requests++;
        const chunk = chunks.shift();
        return (async function* () {
          if (chunk) yield chunk;
        })();
      },
    },
  };
  const result = await generateToolChat({
    client: client as never,
    model: "test",
    contents: [{ role: "user", parts: [{ text: "Read my sheet rows" }] }],
    systemInstruction: "Use evidence",
    tools,
    emit: () => {},
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(requests, 3);
  assert.equal(executions, 1);
  assert.match(result.answer, /remain unchecked/);
  assert.doesNotMatch(result.answer, /rows are Sales/);
});

test("nested provider failures cannot become confirmed successes", async () => {
  const { confirmedToolResult } =
    await import("../src/lib/workflows/tool-contract");
  assert.equal(
    confirmedToolResult({
      successful: true,
      data: { response: { result: { error: "denied" } } },
    }),
    false,
  );
  assert.equal(
    confirmedToolResult({ successful: true, data: { statusCode: 403 } }),
    false,
  );
  assert.equal(
    confirmedToolResult({ successful: true, data: { values: [], errors: [] } }),
    true,
  );
});

test("business intent ranks actual transaction and activity content across unrelated toolkits", async () => {
  const { rankAppTools } = await import("../src/lib/app-tool-result");
  const tools = [
    {
      slug: "CUSTOMPAY_GET_ACCOUNT",
      name: "Get account",
      description: "Account metadata",
    },
    {
      slug: "CUSTOMPAY_LIST_CHARGES",
      name: "List charges",
      description: "Read successful paid transactions",
    },
    {
      slug: "PROJECT_GET_BOARDS",
      name: "Get boards",
      description: "Board metadata",
    },
    {
      slug: "PROJECT_LIST_UPDATES",
      name: "List updates",
      description: "Recent activity comments and updated timestamps",
    },
  ];
  assert.equal(
    rankAppTools(tools, "Check if I made a sale")[0].slug,
    "CUSTOMPAY_LIST_CHARGES",
  );
  assert.equal(
    rankAppTools(tools, "What's new in my account?")[0].slug,
    "PROJECT_LIST_UPDATES",
  );
});
