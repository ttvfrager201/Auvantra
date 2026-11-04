import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { executeOnce } from "../src/lib/app-executions";
import {
  boundedToolData,
  toolResultPayload,
  rankAppTools,
} from "../src/lib/app-tool-result";
import {
  createChatTools,
  type ChatToolServices,
  type AppToolDefinition,
} from "../src/lib/chat-tools";
import {
  encodeAssistantContent,
  decodeAssistantContent,
  type ChatReceipt,
} from "../src/lib/chat-apps";

const identity = {
  organizationId: "org-1",
  userId: "user-1",
  conversationId: "conversation-1",
  requestId: "request-1",
};
test("external calls are claimed atomically and repeated chat retries return saved genuine results", async () => {
  const db = new DatabaseSync(":memory:");
  let calls = 0;
  const execute = async () => {
    calls++;
    return { successful: true, data: { messageId: "real-message-id" } };
  };
  const first = await executeOnce(
    db,
    identity,
    "GMAIL_SEND_EMAIL",
    { subject: "Hello", body: "Hi" },
    execute,
  );
  const replay = await executeOnce(
    db,
    identity,
    "GMAIL_SEND_EMAIL",
    { body: "Hi", subject: "Hello" },
    execute,
  );
  assert.deepEqual(first, replay);
  assert.equal(calls, 1);
  await executeOnce(
    db,
    { ...identity, userId: "other-user" },
    "GMAIL_SEND_EMAIL",
    { subject: "Hello", body: "Hi" },
    execute,
  );
  assert.equal(calls, 2);
  db.close();
});
test("concurrent or interrupted actions are not automatically sent again", async () => {
  const db = new DatabaseSync(":memory:");
  let release!: () => void;
  let calls = 0;
  const first = executeOnce(db, identity, "TOOL", {}, async () => {
    calls++;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    throw new Error("Network lost after sending");
  });
  const second = await executeOnce(db, identity, "TOOL", {}, async () => {
    calls++;
    return { successful: true };
  });
  assert.equal(second.outcomeUnknown, true);
  release();
  const failed = await first;
  assert.equal(failed.outcomeUnknown, true);
  const replay = await executeOnce(db, identity, "TOOL", {}, async () => {
    calls++;
    return { successful: true };
  });
  assert.equal(replay.outcomeUnknown, true);
  assert.equal(calls, 1);
  db.close();
});
test("app data is bounded and credential fields are removed from nested results", () => {
  const safe = boundedToolData({
    access_token: "secret",
    messages: [{ subject: "Real subject", refresh_token: "secret" }],
  });
  assert.deepEqual(safe, { messages: [{ subject: "Real subject" }] });
  const large = toolResultPayload({
    successful: true,
    data: Array.from({ length: 40 }, () => ({ body: "x".repeat(8000) })),
  });
  assert.equal(large.truncated, true);
  assert.ok(Array.isArray(large.data));
  assert.ok((large.data as { body: string }[])[0].body.startsWith("xxx"));
  assert.ok(JSON.stringify(large).length < 19000);
});

test("generic execution requires connected-tool discovery and its verified schema before returning real results", async () => {
  const tool: AppToolDefinition = {
    slug: "GITHUB_LIST_REPOSITORIES",
    name: "List repositories",
    toolkit: "github",
    description: "List repos",
    version: "20261023_00",
    inputParameters: {
      type: "object",
      properties: { per_page: { type: "integer" } },
    },
  };
  let calls = 0;
  const receipts: ChatReceipt[] = [];
  const services: ChatToolServices = {
    catalog: async () => [],
    connected: async () => ["github"],
    discover: async () => [tool],
    describe: async () => tool,
    execute: async (definition, args) => {
      assert.equal(definition.version, "20261023_00");
      assert.deepEqual(args, { per_page: 2 });
      calls++;
      return {
        successful: true,
        data: { repositories: [{ name: "real-repo" }] },
        logId: "log_1",
      };
    },
  };
  const tools = createChatTools(
    services,
    () => {},
    (receipt) => receipts.push(receipt),
  );
  assert.ok(
    (
      await tools.run("execute_app_tool", {
        tool: tool.slug,
        argumentsJson: "{}",
      })
    ).error,
  );
  assert.equal(calls, 0);
  await tools.run("discover_app_tools", {
    query: "repositories",
    toolkit: "github",
  });
  assert.ok(
    (
      await tools.run("execute_app_tool", {
        tool: tool.slug,
        argumentsJson: "{}",
      })
    ).error,
  );
  assert.equal(calls, 0);
  await tools.run("get_app_tool_schema", { tool: tool.slug });
  assert.ok(
    (
      await tools.run("execute_app_tool", {
        tool: tool.slug,
        argumentsJson: "[]",
      })
    ).error,
  );
  await assert.rejects(
    tools.run("execute_app_tool", {
      tool: tool.slug,
      argumentsJson: "{}",
      userId: "other-user",
    }),
  );
  const result = await tools.run("execute_app_tool", {
    tool: tool.slug,
    argumentsJson: '{"per_page":2}',
  });
  assert.equal(result.successful, true);
  assert.equal(calls, 1);
  assert.equal(receipts[0].successful, true);
  assert.deepEqual(result.data, { repositories: [{ name: "real-repo" }] });
  const saved = encodeAssistantContent("Found real-repo.", [], tools.receipts);
  assert.deepEqual(decodeAssistantContent(saved).receipts, receipts);
});
test("a provider cannot substitute a disconnected toolkit while returning an input schema", async () => {
  let calls = 0;
  const tools = createChatTools(
    {
      catalog: async () => [],
      connected: async () => ["gmail"],
      discover: async () => [
        {
          slug: "GMAIL_FETCH_EMAILS",
          name: "Emails",
          description: "",
          toolkit: "gmail",
        },
      ],
      describe: async () => ({
        slug: "GMAIL_FETCH_EMAILS",
        name: "Emails",
        description: "",
        toolkit: "github",
        version: "v1",
        inputParameters: {},
      }),
      execute: async () => {
        calls++;
        return { successful: true };
      },
    },
    () => {},
  );
  await tools.run("discover_app_tools", { query: "email" });
  assert.ok(
    (await tools.run("get_app_tool_schema", { tool: "GMAIL_FETCH_EMAILS" }))
      .error,
  );
  assert.ok(
    (
      await tools.run("execute_app_tool", {
        tool: "GMAIL_FETCH_EMAILS",
        argumentsJson: "{}",
      })
    ).error,
  );
  assert.equal(calls, 0);
});

test("tool discovery ranks the requested action above incidental description matches", () => {
  const tools = [
    {
      slug: "GITHUB_ADD_ACCESS",
      name: "Add app access restrictions",
      description: "Adds to the list of repositories",
    },
    {
      slug: "GITHUB_LIST_REPOSITORIES",
      name: "List repositories for authenticated user",
      description: "List own repos",
    },
  ];
  assert.equal(
    rankAppTools(tools, "list repositories")[0].slug,
    "GITHUB_LIST_REPOSITORIES",
  );
});

test("new execution receipts bind accounts and writes survive version upgrades without duplicate dispatch", async () => {
  const database = new DatabaseSync(":memory:");
  let calls = 0;
  try {
    const invoke = async () => ({ successful: true, data: { id: ++calls } });
    const scoped = { ...identity, accountId: "account-a", toolVersion: "v1" };
    const first = await executeOnce(
      database,
      scoped,
      "CUSTOM_CREATE_RECORD",
      { title: "Reviewed" },
      invoke,
    );
    const replay = await executeOnce(
      database,
      { ...scoped, toolVersion: "v2" },
      "CUSTOM_CREATE_RECORD",
      { title: "Reviewed" },
      invoke,
    );
    assert.deepEqual(first, replay);
    assert.equal(calls, 1);
    await executeOnce(
      database,
      { ...scoped, accountId: "account-b" },
      "CUSTOM_CREATE_RECORD",
      { title: "Reviewed" },
      invoke,
    );
    assert.equal(calls, 2);
  } finally {
    database.close();
  }
});
test("older unscoped write reservations cannot be redispatched after adding account identity", async () => {
  const database = new DatabaseSync(":memory:");
  let calls = 0;
  try {
    await executeOnce(
      database,
      identity,
      "CUSTOM_CREATE_RECORD",
      {},
      async () => {
        calls++;
        throw new Error("Unknown delivery");
      },
    );
    const resumed = await executeOnce(
      database,
      { ...identity, accountId: "account-a" },
      "CUSTOM_CREATE_RECORD",
      {},
      async () => {
        calls++;
        return { successful: true };
      },
    );
    assert.equal(resumed.outcomeUnknown, true);
    assert.equal(calls, 1);
  } finally {
    database.close();
  }
});
