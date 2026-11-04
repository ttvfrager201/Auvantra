import { test } from "node:test";
import assert from "node:assert/strict";
import { createChatTools, type ChatToolServices } from "../src/lib/chat-tools";
import {
  encodeAssistantContent,
  decodeAssistantContent,
  type ChatApp,
} from "../src/lib/chat-apps";
import { boundedHistory } from "../src/lib/chat-history";
import { generateToolChat } from "../src/lib/chat-generation";
import type { GoogleGenAI, Content } from "@google/genai";

const catalog = [
  {
    slug: "gmail",
    name: "Gmail",
    description: "Email for sales and customer inquiries",
    logo: "",
    tools: 61,
    noAuth: false,
    categories: ["email"],
  },
  {
    slug: "googlecalendar",
    name: "Google Calendar",
    description: "Scheduling appointments and events",
    logo: "",
    tools: 47,
    noAuth: false,
    categories: ["scheduling"],
  },
];
function fixture(active = ["gmail"]) {
  const queries: { toolkits: string[]; query: string }[] = [];
  let shown: ChatApp[] = [];
  const services: ChatToolServices = {
    catalog: async () => catalog,
    connected: async () => active,
    discover: async (toolkits, query) => {
      queries.push({ toolkits, query });
      return [
        {
          slug: "GMAIL_LIST_MESSAGES",
          name: "List messages",
          description: "List messages",
          toolkit: "gmail",
        },
        {
          slug: "OTHER_PRIVATE_TOOL",
          name: "Other app",
          description: "Must not leak",
          toolkit: "other",
        },
      ];
    },
  };
  return {
    tools: createChatTools(services, (apps) => {
      shown = apps;
    }),
    queries,
    get shown() {
      return shown;
    },
  };
}

test("tool discovery only queries the current user's connected apps and filters provider results", async () => {
  const f = fixture();
  const result = await f.tools.run("discover_app_tools", { query: "email" });
  assert.deepEqual(f.queries, [{ toolkits: ["gmail"], query: "email" }]);
  assert.deepEqual(
    (result.tools as { slug: string }[]).map((t) => t.slug),
    ["GMAIL_LIST_MESSAGES"],
  );
  const denied = await f.tools.run("discover_app_tools", {
    query: "events",
    toolkit: "googlecalendar",
  });
  assert.deepEqual(denied.tools, []);
  assert.equal(f.queries.length, 1);
  const empty = fixture([]);
  assert.deepEqual(
    (await empty.tools.run("discover_app_tools", { query: "email" })).tools,
    [],
  );
  assert.equal(empty.queries.length, 0);
});

test("chat tool arguments cannot override user identity or invoke arbitrary actions", async () => {
  const { tools } = fixture();
  await assert.rejects(
    tools.run("discover_app_tools", { query: "email", userId: "another-user" }),
  );
  await assert.rejects(
    tools.run("GMAIL_SEND_EMAIL", { to: "customer@example.com" }),
  );
  await assert.rejects(
    tools.run("show_app_connections", {
      apps: [{ slug: "invented", reason: "Connect it" }],
    }),
  );
  assert.deepEqual(tools.cards, []);
});

test("workflow recommendations use actual catalog apps with live connection state", async () => {
  const f = fixture();
  const found = await f.tools.run("find_workflow_apps", {
    query: "calendar appointments",
  });
  assert.equal((found.apps as ChatApp[])[0].slug, "googlecalendar");
  await f.tools.run("show_app_connections", {
    apps: [
      { slug: "gmail", reason: "Handle inquiries." },
      { slug: "googlecalendar", reason: "Schedule appointments." },
    ],
  });
  assert.equal(f.shown[0].connected, true);
  assert.equal(f.shown[1].connected, false);
  assert.equal(f.shown[1].name, "Google Calendar");
});

test("rich app cards survive saved conversation replay without polluting model history", async () => {
  const f = fixture();
  await f.tools.run("show_app_connections", {
    apps: [{ slug: "gmail", reason: "Handle inquiries." }],
  });
  const saved = encodeAssistantContent(
    "Use Gmail for inquiries.",
    f.tools.cards,
  );
  assert.deepEqual(decodeAssistantContent(saved), {
    content: "Use Gmail for inquiries.",
    apps: f.tools.cards,
  });
  assert.deepEqual(decodeAssistantContent("Legacy plain reply"), {
    content: "Legacy plain reply",
    apps: [],
  });
  assert.deepEqual(
    boundedHistory(
      [{ role: "assistant", content: saved, request_id: "previous" }],
      "current",
      "Hi",
    ),
    [{ role: "model", parts: [{ text: "Use Gmail for inquiries." }] }],
  );
  const bad =
    "[agentos-message-v1]\n" +
    JSON.stringify({ text: "Hello", apps: [{ slug: "javascript:alert(1)" }] });
  assert.equal(decodeAssistantContent(bad).content, bad);
  const literal =
    "[agentos-message-v1]\n" +
    JSON.stringify({ text: "Not a real card", apps: f.tools.cards });
  assert.deepEqual(
    decodeAssistantContent(encodeAssistantContent(literal, [])),
    { content: literal, apps: [] },
  );
});

function modelStub(responses: unknown[][], seen: unknown[]) {
  return {
    models: {
      async generateContentStream(config: unknown) {
        seen.push(structuredClone(config));
        const chunks = responses.shift() || [];
        return (async function* () {
          for (const chunk of chunks) yield chunk;
        })();
      },
    },
  } as unknown as Pick<GoogleGenAI, "models">;
}
test("Gemini tool loop preserves thought signatures, feeds discovery results back, and streams the final answer", async () => {
  const seen: unknown[] = [];
  const f = fixture();
  const parts = [
    {
      thoughtSignature: "signed-context",
      functionCall: { id: "call-1", name: "list_connected_apps", args: {} },
    },
  ];
  const client = modelStub(
    [
      [
        {
          candidates: [{ content: { parts }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 10, totalTokenCount: 12 },
        },
      ],
      [
        {
          text: "Gmail is connected.",
          candidates: [
            {
              content: { parts: [{ text: "Gmail is connected." }] },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 20,
            candidatesTokenCount: 4,
            totalTokenCount: 24,
          },
        },
      ],
    ],
    seen,
  );
  const events: unknown[] = [];
  const result = await generateToolChat({
    client,
    model: "gemini-3.5-flash-lite",
    contents: [
      { role: "user", parts: [{ text: "Which apps are connected?" }] },
    ],
    systemInstruction: "Use tools.",
    tools: f.tools,
    emit: (event) => events.push(event),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(result.answer, "Gmail is connected.");
  assert.equal(result.usage.totalTokenCount, 36);
  const followup = seen[1] as { contents: Content[] };
  assert.deepEqual(followup.contents[1], { role: "model", parts });
  assert.equal(followup.contents[2].parts?.[0].functionResponse?.id, "call-1");
  assert.ok(
    events.some((event) => (event as { type: string }).type === "activity"),
  );
});

test("tool loop has a bounded number of calls and finishes with tools disabled", async () => {
  const seen: unknown[] = [];
  const response = [
    {
      candidates: [
        {
          content: {
            parts: [
              { functionCall: { name: "list_connected_apps", args: {} } },
            ],
          },
          finishReason: "STOP",
        },
      ],
    },
  ];
  const client = modelStub(
    [
      response,
      response,
      response,
      response,
      response,
      response,
      [{ text: "Gmail is connected.", candidates: [{ finishReason: "STOP" }] }],
    ],
    seen,
  );
  await generateToolChat({
    client,
    model: "gemini-3.5-flash-lite",
    contents: [],
    systemInstruction: "Use tools.",
    tools: fixture().tools,
    emit: () => {},
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(seen.length, 7);
  assert.equal(
    (seen[6] as { config: { tools?: unknown } }).config.tools,
    undefined,
  );
});

test("anything new follows board discovery with real discovered activity retrieval", async () => {
  const executed: string[] = [];
  const definitions = [
    "MONDAY_LIST_BOARDS",
    "MONDAY_GET_BOARD_ITEMS",
    "MONDAY_GET_UPDATES",
  ].map((slug) => ({
    slug,
    name: slug,
    description: "Read records",
    toolkit: "monday",
    version: "test",
    inputParameters: { type: "object" },
  }));
  const tools = createChatTools(
    {
      catalog: async () => [],
      connected: async () => ["monday"],
      discover: async () => definitions,
      describe: async (slug) => definitions.find((d) => d.slug === slug)!,
      execute: async (tool) => {
        executed.push(tool.slug);
        return {
          successful: true,
          data: tool.slug.includes("BOARDS")
            ? { boards: [{ id: "1", name: "Work" }] }
            : {
                items: [
                  {
                    id: "2",
                    name: "New task",
                    created_at: "2026-11-01T12:00:00Z",
                  },
                ],
              },
        };
      },
    },
    () => {},
  );
  const call = (name: string, args: Record<string, unknown>) => [
    {
      candidates: [
        {
          content: { parts: [{ functionCall: { name, args } }] },
          finishReason: "STOP",
        },
      ],
    },
  ];
  const text = (value: string) => [
    {
      candidates: [
        { content: { parts: [{ text: value }] }, finishReason: "STOP" },
      ],
    },
  ];
  const seen: unknown[] = [];
  const events: { type: string; text?: string }[] = [];
  const result = await generateToolChat({
    client: modelStub(
      [
        call("discover_app_tools", {
          toolkit: "monday",
          query: "boards items updates comments",
        }),
        call("get_app_tool_schema", { tool: "MONDAY_LIST_BOARDS" }),
        call("execute_app_tool", {
          tool: "MONDAY_LIST_BOARDS",
          argumentsJson: "{}",
        }),
        text("You have one active board."),
        call("get_app_tool_schema", { tool: "MONDAY_GET_BOARD_ITEMS" }),
        call("execute_app_tool", {
          tool: "MONDAY_GET_BOARD_ITEMS",
          argumentsJson: JSON.stringify({ board_id: "1" }),
        }),
        call("get_app_tool_schema", { tool: "MONDAY_GET_UPDATES" }),
        call("execute_app_tool", {
          tool: "MONDAY_GET_UPDATES",
          argumentsJson: JSON.stringify({ board_id: "1" }),
        }),
        text(
          "Recently created: New task (November 1). No prior comparison is available.",
        ),
      ],
      seen,
    ),
    model: "gemini-test",
    contents: [
      {
        role: "user",
        parts: [{ text: "Check my Monday account. Is there anything new?" }],
      },
    ],
    systemInstruction: "Use tools.",
    tools,
    emit: (e) => events.push(e),
    signal: AbortSignal.timeout(5000),
  });
  assert.deepEqual(
    executed,
    definitions.map((d) => d.slug),
  );
  assert.ok(!result.answer.includes("one active board"));
  assert.ok(result.answer.includes("No prior comparison"));
  assert.ok(
    events.some((e) => e.type === "activity" && e.text?.includes("beyond")),
  );
  assert.equal(seen.length, 9);
});
