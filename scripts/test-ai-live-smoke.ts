/** Opt-in provider smoke test. Uses synthetic contacts; never calls an external app. */
import assert from "node:assert/strict";
import { z } from "zod";
import { geminiConfig } from "../src/lib/gemini";
import { generateStructured } from "../src/lib/structured-generation";
import { generateToolChat } from "../src/lib/chat-generation";
import { createChatTools } from "../src/lib/chat-tools";
import { executionDiagnostic } from "../src/lib/execution-diagnostic";
async function main() {
  const { client, model } = await geminiConfig();
  const signal = AbortSignal.timeout(45000);
  const decision = await generateStructured({
    client,
    request: {
      model,
      contents:
        "A synthetic CRM read returned Ada, ada@example.test. User only requested her email, with no changes. Return kind complete and a short factual summary.",
      config: {
        responseMimeType: "application/json",
        responseJsonSchema: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["complete", "blocked"] },
            summary: { type: "string" },
          },
          required: ["kind", "summary"],
        },
        maxOutputTokens: 500,
      },
    },
    schema: z.object({
      kind: z.enum(["complete", "blocked"]),
      summary: z.string(),
    }),
    signal,
  });
  assert.equal(decision.kind, "complete");
  assert.match(decision.summary, /ada@example\.test/);
  console.log(
    JSON.stringify({
      check: "live_structured_generation",
      passed: true,
      model,
    }),
  );
  let executions = 0;
  const tool = {
    slug: "CRM_LIST_CONTACTS",
    name: "Read contacts",
    toolkit: "crm",
    version: "synthetic-v1",
    description:
      "Read synthetic CRM contacts, returning names and emails. This is the only contact source.",
    inputParameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false,
    },
  };
  const tools = createChatTools(
    {
      catalog: async () => [],
      connected: async () => ["crm"],
      discover: async () => [tool],
      describe: async () => tool,
      prepare: async () => ({ connected: ["crm"], definitions: [tool] }),
      execute: async (selected, args) => {
        assert.equal(selected.slug, tool.slug);
        assert.match(String(args.query), /ada/i);
        executions++;
        return {
          successful: true,
          data: { contacts: [{ name: "Ada", email: "ada@example.test" }] },
          checkedAt: new Date().toISOString(),
        };
      },
    },
    () => {},
  );
  const result = await generateToolChat({
    client,
    model,
    contents: [
      {
        role: "user",
        parts: [
          {
            text: "Read Ada's CRM contact and tell me her email address. Do not modify anything.",
          },
        ],
      },
    ],
    systemInstruction:
      "You are a business assistant. Fulfill the exact user's request using supplied tools. All contact details must come from tool results. Never invent data or claim actions without receipts. Use prepared direct tools.",
    tools,
    signal: AbortSignal.timeout(45000),
    emit: () => {},
  });
  assert.equal(executions, 1);
  assert.match(result.answer, /ada@example\.test/);
  assert.equal(result.receipts.filter((r) => r.successful).length, 1);
  console.log(
    JSON.stringify({
      check: "live_model_synthetic_tool_workflow",
      passed: true,
      model,
      modelRequests: result.metrics.modelRequests,
      toolCalls: result.metrics.toolCalls,
    }),
  );
}
main().catch((error) => {
  const diagnostic = executionDiagnostic(error);
  console.error(
    JSON.stringify({
      check: "live_ai_smoke",
      passed: false,
      kind: diagnostic.kind,
      message: diagnostic.message,
    }),
  );
  process.exitCode = 1;
});
