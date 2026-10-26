import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GenerateContentResponse,
  type GenerateContentParameters,
} from "@google/genai";
import {
  geminiSettings,
  createGeminiFallback,
  type GeminiClient,
} from "../src/lib/gemini-routing";
import { AppError } from "../src/lib/security";
import { generateToolChat } from "../src/lib/chat-generation";
import { createChatTools } from "../src/lib/chat-tools";
const model = "gemini-3.1-flash-lite";
const response = (text = "Hello") =>
  Object.assign(new GenerateContentResponse(), {
    candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
  });
const failure = (status: number) =>
  Object.assign(new Error("private provider details"), { status });
function client(
  run: (input: GenerateContentParameters) => Promise<GenerateContentResponse>,
  stream?: (
    input: GenerateContentParameters,
  ) => Promise<AsyncGenerator<GenerateContentResponse>>,
): GeminiClient {
  return {
    models: {
      generateContent: run,
      generateContentStream:
        stream ||
        (async (input) => {
          const result = await run(input);
          return (async function* () {
            yield result;
          })();
        }),
    },
  };
}
const request = { model, contents: "hello" };
async function collect(router: ReturnType<typeof createGeminiFallback>) {
  const chunks = [];
  for await (const chunk of await router.client.models.generateContentStream(
    request,
  ))
    chunks.push(chunk);
  return chunks;
}
test("Gemini settings default to 3.1 Flash Lite and deduplicate ordered keys/models", () => {
  assert.equal(geminiSettings({ GEMINI_API_KEY: "key" }).models[0], model);
  const settings = geminiSettings({
    GEMINI_API_KEY: " first ",
    GEMINI_FALLBACK_API_KEYS: "first, second, , third",
    GEMINI_MODEL: model,
    GEMINI_FALLBACK_MODELS: `${model}, gemini-2.5-flash-lite`,
  });
  assert.deepEqual(settings.keys, ["first", "second", "third"]);
  assert.deepEqual(settings.models, [model, "gemini-2.5-flash-lite"]);
  assert.equal(
    geminiSettings({ GEMINI_FALLBACK_API_KEYS: "backup" }).keys[0],
    "backup",
  );
  for (const env of [
    {},
    { GEMINI_API_KEY: "secret", GEMINI_MODEL: "Gemini 3.1 Flash Lite" },
    { GEMINI_API_KEY: "secret", GEMINI_REQUEST_TIMEOUT_MS: "bad" },
  ])
    assert.throws(
      () => geminiSettings(env),
      (error) => error instanceof Error && !error.message.includes("secret"),
    );
});
test("routing tries keys for the primary model before configured fallback models", async () => {
  const calls: string[] = [];
  const first = client(async (input) => {
    calls.push(`first:${input.model}`);
    if (input.model === model) throw failure(429);
    return response();
  });
  const backup = client(async (input) => {
    calls.push(`backup:${input.model}`);
    throw failure(429);
  });
  const router = createGeminiFallback([
    { client: first, model },
    { client: backup, model },
    { client: first, model: "gemini-2.5-flash-lite" },
    { client: backup, model: "gemini-2.5-flash-lite" },
  ]);
  await router.client.models.generateContent(request);
  assert.deepEqual(calls, [
    `first:${model}`,
    `backup:${model}`,
    "first:gemini-2.5-flash-lite",
  ]);
  assert.equal(router.model, "gemini-2.5-flash-lite");
});
test("fallback handles quota, credentials, unavailable models and provider outages", async () => {
  for (const status of [401, 403, 404, 429, 500, 502, 503, 504]) {
    let used = 0;
    const router = createGeminiFallback([
      {
        model,
        client: client(async () => {
          throw failure(status);
        }),
      },
      {
        model,
        client: client(async () => {
          used++;
          return response();
        }),
      },
    ]);
    await router.client.models.generateContent(request);
    assert.equal(used, 1);
  }
});
test("bad requests and application errors do not trigger fallback", async () => {
  for (const error of [failure(400), new AppError("Application failed", 503)]) {
    let used = 0;
    const router = createGeminiFallback([
      {
        model,
        client: client(async () => {
          throw error;
        }),
      },
      {
        model,
        client: client(async () => {
          used++;
          return response();
        }),
      },
    ]);
    await assert.rejects(router.client.models.generateContent(request));
    assert.equal(used, 0);
  }
});
test("fallback adapts model-specific thinking and disables SDK retry multiplication", async () => {
  let seen: GenerateContentParameters | undefined;
  const router = createGeminiFallback(
    [
      {
        model: "gemini-2.5-flash-lite",
        client: client(async (input) => {
          seen = input;
          return response();
        }),
      },
    ],
    9000,
  );
  await router.client.models.generateContent({
    ...request,
    config: {
      responseMimeType: "application/json",
      httpOptions: { timeout: 45000 },
    },
  });
  assert.deepEqual(seen?.config?.thinkingConfig, { thinkingBudget: 0 });
  assert.equal(seen?.config?.responseMimeType, "application/json");
  assert.equal(seen?.config?.httpOptions?.timeout, 9000);
  assert.equal(seen?.config?.httpOptions?.retryOptions?.attempts, 1);
});
test("stream fallback catches failures before the first chunk, including iterator failures", async () => {
  const router = createGeminiFallback([
    {
      model,
      client: client(
        async () => response(),
        async () => {
          return (async function* () {
            throw failure(429);
            yield response();
          })();
        },
      ),
    },
    {
      model: "gemini-2.5-flash-lite",
      client: client(async () => response("backup")),
    },
  ]);
  const chunks = await collect(router);
  assert.equal(chunks[0].text, "backup");
  assert.equal(router.model, "gemini-2.5-flash-lite");
});
test("streamed partial output is never replayed through another key or model", async () => {
  let backup = 0;
  const router = createGeminiFallback([
    {
      model,
      client: client(
        async () => response(),
        async () => {
          return (async function* () {
            yield response("partial");
            throw failure(503);
          })();
        },
      ),
    },
    {
      model,
      client: client(async () => {
        backup++;
        return response();
      }),
    },
  ]);
  const seen: string[] = [];
  await assert.rejects(async () => {
    for await (const chunk of await router.client.models.generateContentStream(
      request,
    ))
      seen.push(chunk.text || "");
  });
  assert.deepEqual(seen, ["partial"]);
  assert.equal(backup, 0);
});
test("aborted requests do not consume fallback routes", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const router = createGeminiFallback([
    {
      model,
      client: client(async () => {
        calls++;
        return response();
      }),
    },
  ]);
  await assert.rejects(
    router.client.models.generateContent({
      ...request,
      config: { abortSignal: controller.signal },
    }),
  );
  assert.equal(calls, 0);
});
test("quota fallback between tool rounds preserves signatures and executes the tool once", async () => {
  let rounds = 0,
    executions = 0;
  const tool = {
    slug: "GMAIL_GET_MESSAGES",
    name: "Get messages",
    toolkit: "gmail",
    description: "Read messages",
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
          categories: ["email"],
        },
      ],
      connected: async () => ["gmail"],
      discover: async () => [tool],
      describe: async () => tool,
      execute: async () => {
        executions++;
        return {
          successful: true,
          data: { messages: [{ subject: "Actual subject" }] },
        };
      },
    },
    () => {},
  );
  const calls = [
    {
      name: "discover_app_tools",
      args: { query: "messages", toolkit: "gmail" },
    },
    { name: "get_app_tool_schema", args: { tool: tool.slug } },
    {
      name: "execute_app_tool",
      args: { tool: tool.slug, argumentsJson: "{}" },
    },
  ];
  const primary = client(async () => {
    const call = calls[rounds++];
    if (!call) throw failure(429);
    return Object.assign(new GenerateContentResponse(), {
      candidates: [
        {
          content: {
            parts: [
              { functionCall: call, thoughtSignature: "original-signature" },
            ],
          },
          finishReason: "STOP",
        },
      ],
    });
  });
  let backupContents: GenerateContentParameters["contents"] | undefined;
  const backup = client(async (input) => {
    backupContents = input.contents;
    return response("Actual subject was retrieved.");
  });
  const router = createGeminiFallback([
    { model, client: primary },
    { model, client: backup },
  ]);
  const result = await generateToolChat({
    client: router.client,
    model,
    contents: [{ role: "user", parts: [{ text: "Read my messages" }] }],
    systemInstruction: "Use actual results.",
    tools,
    emit: () => {},
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(executions, 1);
  assert.equal(result.receipts.length, 1);
  assert.equal(result.answer, "Actual subject was retrieved.");
  assert.ok(JSON.stringify(backupContents).includes("original-signature"));
  assert.ok(JSON.stringify(backupContents).includes("Actual subject"));
});
test("a model is pinned after streaming starts while backup keys remain available", async () => {
  let rounds = 0,
    otherModel = 0;
  const primary = client(async () => {
    if (rounds++) throw failure(429);
    return response();
  });
  const router = createGeminiFallback([
    { model, client: primary },
    {
      model: "gemini-2.5-flash-lite",
      client: client(async () => {
        otherModel++;
        return response();
      }),
    },
  ]);
  await collect(router);
  await assert.rejects(collect(router));
  assert.equal(otherModel, 0);
});
