import assert from "node:assert/strict";
import { test } from "node:test";
import type { Content, GenerateContentResponse } from "@google/genai";
import { createChatTools, type ChatToolServices } from "../src/lib/chat-tools";
import {
  generateToolChat,
  type ChatGenerationState,
} from "../src/lib/chat-generation";
import {
  trimGeminiRequest,
  bridgeToolHistory,
} from "../src/lib/gemini/context";
import type { GeminiClient } from "../src/lib/gemini-routing";

const definition = {
  slug: "CRM_LIST_CONTACTS",
  name: "List contacts",
  toolkit: "crm",
  version: "v1",
  description: "Read contacts",
  inputParameters: { type: "object", properties: {} },
};
function services(overrides: Partial<ChatToolServices> = {}): ChatToolServices {
  return {
    catalog: async () => [],
    connected: async () => ["crm"],
    discover: async () => [definition],
    describe: async () => definition,
    prepare: async () => ({
      connected: ["crm"],
      definitions: [definition],
      authorizationKey: "account-v1",
    }),
    execute: async () => ({
      successful: true,
      data: { contacts: [{ name: "Ada" }] },
    }),
    ...overrides,
  };
}
function client(
  round: (n: number, input: any) => Partial<GenerateContentResponse>,
): GeminiClient {
  let n = 0;
  return {
    models: {
      generateContent: async () => {
        throw new Error("unused");
      },
      generateContentStream: async (input) =>
        (async function* () {
          yield round(n++, input) as GenerateContentResponse;
        })(),
    },
  };
}
const reply = (text: string) =>
  ({
    candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
  }) as Partial<GenerateContentResponse>;

test("restored discovered tool schemas remain available as direct functions", async () => {
  const tools = createChatTools(services(), () => {});
  await tools.prepare("Read CRM contacts");
  await tools.run("discover_app_tools", { query: "contacts" });
  const extra = { ...definition, slug: "CRM_GET_CONTACT", name: "Get contact" };
  const state = tools.snapshot();
  state.described.push(extra);
  state.discovered.push(extra);
  const restored = createChatTools(
    services({
      prepare: async () => ({
        connected: ["crm"],
        definitions: [definition],
        authorizationKey: "account-v1",
      }),
    }),
    () => {},
  );
  restored.restore(state);
  await restored.prepare("Read CRM contacts");
  assert.ok(restored.declarations.some((d) => d.name === extra.slug));
});

test("temporary discovery failures do not poison the entire turn", async () => {
  let attempts = 0;
  const tools = createChatTools(
    services({
      discover: async () => {
        if (++attempts === 1)
          throw Object.assign(new Error("Temporary outage"), { status: 503 });
        return [definition];
      },
    }),
    () => {},
  );
  await assert.rejects(tools.run("discover_app_tools", { query: "contacts" }));
  const result = await tools.run("discover_app_tools", { query: "contacts" });
  assert.equal(attempts, 2);
  assert.equal((result.tools as unknown[]).length, 1);
});

test("resuming chat replaces preparation metadata while rechecking authorization", async () => {
  let preparations = 0;
  const tools = createChatTools(
    services({
      prepare: async () => {
        preparations++;
        return { connected: ["crm"], definitions: [definition] };
      },
    }),
    () => {},
  );
  let saved: ChatGenerationState | undefined;
  await generateToolChat({
    client: client(() => reply("unused")),
    model: "gemini-test",
    contents: [{ role: "user", parts: [{ text: "Read contacts" }] }],
    systemInstruction: "test",
    tools,
    emit: () => {},
    signal: new AbortController().signal,
    checkpoint: async (state) => {
      saved = structuredClone(state);
    },
    yieldAfterMs: 0,
  });
  await generateToolChat({
    client: client(() => reply("unused")),
    model: "gemini-test",
    contents: [],
    systemInstruction: "",
    tools: createChatTools(
      services({
        prepare: async () => {
          preparations++;
          return { connected: ["crm"], definitions: [definition] };
        },
      }),
      () => {},
    ),
    emit: () => {},
    signal: new AbortController().signal,
    resume: saved,
    checkpoint: async (state) => {
      saved = structuredClone(state);
    },
    yieldAfterMs: 0,
  });
  assert.equal(preparations, 2);
  assert.equal(
    saved!.contents.filter((c) =>
      c.parts?.some((p) =>
        p.text?.startsWith("Server-verified tool preparation"),
      ),
    ).length,
    1,
  );
});

test("exhausting preparation rounds still permits a prepared execution", async () => {
  let executions = 0;
  const tools = createChatTools(
    services({
      execute: async () => {
        executions++;
        return { successful: true, data: { contacts: [] } };
      },
    }),
    () => {},
  );
  const resume: ChatGenerationState = {
    contents: [{ role: "user", parts: [{ text: "Read contacts" }] }],
    question: "Read contacts",
    systemInstruction: "test",
    answer: "",
    usage: {},
    executionRounds: 0,
    preparationRounds: 6,
    modelRequests: 6,
    toolCalls: 6,
    executionCalls: 0,
    redirected: false,
  };
  await generateToolChat({
    client: client((n, input) => {
      if (n) return reply("No contacts were returned.");
      assert.ok(
        input.config.tools?.[0].functionDeclarations.some(
          (d: any) => d.name === definition.slug,
        ),
      );
      assert.ok(
        !input.config.tools[0].functionDeclarations.some(
          (d: any) => d.name === "discover_app_tools",
        ),
      );
      return {
        candidates: [
          {
            content: {
              parts: [{ functionCall: { name: definition.slug, args: {} } }],
            },
            finishReason: "STOP",
          },
        ],
      } as Partial<GenerateContentResponse>;
    }),
    model: "gemini-test",
    contents: [],
    systemInstruction: "",
    tools,
    emit: () => {},
    signal: new AbortController().signal,
    resume,
  });
  assert.equal(executions, 1);
});

for (const bridged of [false, true])
  test(`context trimming retains original objective and tool ledger (bridged=${bridged})`, () => {
    const contents: Content[] = [
      { role: "user", parts: [{ text: "old question" }] },
      { role: "model", parts: [{ text: "x".repeat(47000) }] },
      {
        role: "user",
        parts: [{ text: "Find Ada's contacts and summarize their emails" }],
      },
      {
        role: "model",
        parts: [{ functionCall: { name: definition.slug, args: {} } }],
      },
      {
        role: "user",
        parts: [
          {
            functionResponse: {
              name: definition.slug,
              response: { data: "x".repeat(3000) },
            },
          },
        ],
      },
      {
        role: "user",
        parts: [
          {
            text: "Missing verified content. Continue with a relevant authorized content read. Do not repeat metadata reads.",
          },
        ],
      },
    ];
    const input = bridged
      ? bridgeToolHistory(contents, contents.length)
      : contents;
    const trimmed = trimGeminiRequest({
      model: "gemini-test",
      contents: input,
    });
    const json = JSON.stringify(trimmed.contents);
    assert.ok(json.includes("Find Ada's contacts"));
    assert.ok(json.includes(definition.slug));
    assert.ok(!json.includes("old question"));
  });

test("an aborted tool call ends generation without another model request", async () => {
  const controller = new AbortController();
  let requests = 0;
  const tools = createChatTools(
    services({
      execute: async () => {
        controller.abort(new Error("User stopped"));
        return new Promise(() => {});
      },
    }),
    () => {},
  );
  await assert.rejects(
    generateToolChat({
      client: client(() => {
        requests++;
        return {
          candidates: [
            {
              content: {
                parts: [{ functionCall: { name: definition.slug, args: {} } }],
              },
              finishReason: "STOP",
            },
          ],
        } as Partial<GenerateContentResponse>;
      }),
      model: "gemini-test",
      contents: [{ role: "user", parts: [{ text: "Read contacts" }] }],
      systemInstruction: "test",
      tools,
      emit: () => {},
      signal: controller.signal,
    }),
    /User stopped/,
  );
  assert.equal(requests, 1);
});

test("the model receives actionable redacted preparation errors", async () => {
  const tools = createChatTools(
    services({
      discover: async () => {
        throw new Error(
          "Invalid parameter: query must be shorter. access_token=secret-value",
        );
      },
    }),
    () => {},
  );
  await generateToolChat({
    client: client((n, input) => {
      if (n === 0)
        return {
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      name: "discover_app_tools",
                      args: { query: "contacts" },
                    },
                  },
                ],
              },
              finishReason: "STOP",
            },
          ],
        } as Partial<GenerateContentResponse>;
      const context = JSON.stringify(input.contents);
      assert.ok(context.includes("query must be shorter"));
      assert.ok(!context.includes("secret-value"));
      return reply("I need a shorter query.");
    }),
    model: "gemini-test",
    contents: [{ role: "user", parts: [{ text: "Read contacts" }] }],
    systemInstruction: "test",
    tools,
    emit: () => {},
    signal: new AbortController().signal,
  });
});

test("a mixed preparation/execution round charges only external calls to the execution budget", async () => {
  let saved: ChatGenerationState | undefined;
  const tools = createChatTools(services(), () => {});
  await generateToolChat({
    client: client((n) =>
      n
        ? reply("Read complete.")
        : ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        name: "get_app_tool_schema",
                        args: { tool: definition.slug },
                      },
                    },
                    { functionCall: { name: definition.slug, args: {} } },
                  ],
                },
                finishReason: "STOP",
              },
            ],
          } as Partial<GenerateContentResponse>),
    ),
    model: "gemini-test",
    contents: [{ role: "user", parts: [{ text: "Read contacts" }] }],
    systemInstruction: "test",
    tools,
    emit: () => {},
    signal: new AbortController().signal,
    checkpoint: async (state) => {
      saved = structuredClone(state);
    },
  });
  assert.equal(saved!.executionCalls, 1);
  assert.equal(saved!.preparationRounds, 1);
  assert.equal(saved!.executionRounds, 1);
});

test("truncated tool proposals are repaired before dispatch", async () => {
  let executions = 0;
  const tools = createChatTools(
    services({
      execute: async () => {
        executions++;
        return { successful: true, data: { contacts: [] } };
      },
    }),
    () => {},
  );
  await generateToolChat({
    client: client((n, input) => {
      if (n === 2) return reply("No contacts were returned.");
      if (n === 1)
        assert.match(
          JSON.stringify(input.contents),
          /No calls from this response were executed/,
        );
      return {
        candidates: [
          {
            content: {
              parts: [{ functionCall: { name: definition.slug, args: {} } }],
            },
            finishReason: n ? "STOP" : "MAX_TOKENS",
          },
        ],
      } as Partial<GenerateContentResponse>;
    }),
    model: "gemini-test",
    contents: [{ role: "user", parts: [{ text: "Read contacts" }] }],
    systemInstruction: "test",
    tools,
    emit: () => {},
    signal: new AbortController().signal,
  });
  assert.equal(executions, 1);
});

test("a changed authorization boundary drops restored tools and read observations", async () => {
  const tools = createChatTools(services(), () => {});
  await tools.prepare("Read contacts");
  await tools.run(definition.slug, {});
  const restored = createChatTools(
    services({
      prepare: async () => ({
        connected: [],
        definitions: [],
        authorizationKey: "revoked",
      }),
    }),
    () => {},
  );
  restored.restore(tools.snapshot());
  await restored.prepare("Read contacts");
  assert.ok(!restored.declarations.some((d) => d.name === definition.slug));
  assert.equal(restored.verification().confirmed, 0);
});

test("memoized preparation errors remain redacted on repeated calls", async () => {
  const tools = createChatTools(
    services({
      discover: async () => {
        throw new Error("Invalid query. access_token=secret-value");
      },
    }),
    () => {},
  );
  await assert.rejects(tools.run("discover_app_tools", { query: "contacts" }));
  const memoized = await tools.run("discover_app_tools", { query: "contacts" });
  assert.ok(!JSON.stringify(memoized).includes("secret-value"));
  assert.match(String(memoized.error), /Invalid query/);
});

test("an equivalent discovery failure does not disable a different working tool", async () => {
  let executed = 0;
  const tools = createChatTools(
    services({
      discover: async () => {
        throw new Error("Unsupported search filter");
      },
      execute: async () => {
        executed++;
        return { successful: true, data: { contacts: [] } };
      },
    }),
    () => {},
  );
  await generateToolChat({
    client: client((n) => {
      if (n > 2) return reply("No contacts were returned.");
      return {
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall:
                    n < 2
                      ? {
                          name: "discover_app_tools",
                          args: { query: "contacts" },
                        }
                      : { name: definition.slug, args: {} },
                },
              ],
            },
            finishReason: "STOP",
          },
        ],
      } as Partial<GenerateContentResponse>;
    }),
    model: "gemini-test",
    contents: [{ role: "user", parts: [{ text: "Read contacts" }] }],
    systemInstruction: "test",
    tools,
    emit: () => {},
    signal: new AbortController().signal,
  });
  assert.equal(executed, 1);
});

test("a proven pre-dispatch schema change permits execution after schema refresh", async () => {
  let executions = 0;
  const tools = createChatTools(
    services({
      describe: async () => ({ ...definition, version: "v2" }),
      execute: async () => {
        if (++executions === 1)
          return {
            successful: false,
            schemaChanged: true,
            error: "Schema changed before dispatch",
          };
        return { successful: true, data: { contacts: [] } };
      },
    }),
    () => {},
  );
  await tools.prepare("Read contacts");
  assert.equal((await tools.run(definition.slug, {})).successful, false);
  assert.ok(!tools.declarations.some((d) => d.name === definition.slug));
  await tools.run("get_app_tool_schema", { tool: definition.slug });
  assert.equal((await tools.run(definition.slug, {})).successful, true);
  assert.equal(executions, 2);
});

test("uncertain external writes remain tombstoned across schema preparation", async () => {
  let executions = 0;
  const write = {
    ...definition,
    slug: "CRM_CREATE_CONTACT",
    name: "Create contact",
  };
  const tools = createChatTools(
    services({
      prepare: async () => ({
        connected: ["crm"],
        definitions: [write],
        authorizationKey: "v1",
      }),
      execute: async () => {
        executions++;
        throw new Error("Connection lost after request");
      },
    }),
    () => {},
  );
  await tools.prepare("Create contact");
  await tools.run(write.slug, {});
  await tools.prepare("Create contact");
  const result = await tools.run(write.slug, {});
  assert.equal(result.reusedObservation, true);
  assert.equal(result.successful, false);
  assert.equal(executions, 1);
});

test("the model request allowance survives worker resumptions", async () => {
  let requests = 0;
  const resume: ChatGenerationState = {
    contents: [{ role: "user", parts: [{ text: "Read contacts" }] }],
    question: "Read contacts",
    systemInstruction: "test",
    answer: "",
    usage: {},
    executionRounds: 0,
    preparationRounds: 0,
    modelRequests: 14,
    toolCalls: 0,
    executionCalls: 0,
    redirected: false,
  };
  await assert.rejects(
    generateToolChat({
      client: client(() => {
        requests++;
        return reply("unexpected");
      }),
      model: "gemini-test",
      contents: [],
      systemInstruction: "",
      emit: () => {},
      signal: new AbortController().signal,
      resume,
    }),
    /budget/,
  );
  assert.equal(requests, 0);
});
