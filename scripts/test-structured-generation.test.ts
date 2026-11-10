import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import type { GenerateContentResponse } from "@google/genai";
import type { GeminiClient } from "../src/lib/gemini-routing";
import { generateStructured } from "../src/lib/structured-generation";
const schema = z.object({
  kind: z.enum(["complete", "blocked"]),
  summary: z.string().min(1),
});
function fixture(responses: (string | Error)[]) {
  const requests: any[] = [];
  let charged = 0,
    metered = 0;
  const client: GeminiClient = {
    models: {
      generateContentStream: async () => {
        throw new Error("unused");
      },
      generateContent: async (input) => {
        requests.push(input);
        const response = responses.shift();
        if (response instanceof Error) throw response;
        return {
          text: response,
          modelVersion: "gemini-actual",
          usageMetadata: { totalTokenCount: 10 },
        } as GenerateContentResponse;
      },
    },
  };
  const run = () =>
    generateStructured({
      client,
      request: {
        model: "gemini-test",
        contents: "Read requested contacts",
        config: { systemInstruction: "Return JSON" },
      },
      schema,
      signal: new AbortController().signal,
      beforeAttempt: async () => {
        charged++;
      },
      onUsage: (_, model) => {
        assert.equal(model, "gemini-actual");
        metered++;
      },
    });
  return { run, requests, counts: () => ({ charged, metered }) };
}
for (const invalid of [
  '{"kind":',
  '{"kind":"action","summary":"test"}',
  "```json\n{}\n```",
  "",
])
  test(`invalid structured output gets one metered correction: ${JSON.stringify(invalid)}`, async () => {
    const f = fixture([invalid, '{"kind":"complete","summary":"Verified"}']);
    assert.equal((await f.run()).kind, "complete");
    assert.deepEqual(f.counts(), { charged: 2, metered: 2 });
    assert.equal(f.requests[0].contents, f.requests[1].contents);
    assert.match(
      f.requests[1].config.systemInstruction,
      /previous response failed validation/,
    );
  });
test("valid output needs only one request", async () => {
  const f = fixture(['{"kind":"blocked","summary":"Missing destination"}']);
  assert.equal((await f.run()).kind, "blocked");
  assert.deepEqual(f.counts(), { charged: 1, metered: 1 });
});
test("repeated malformed output terminates after one repair", async () => {
  const f = fixture([
    "invalid",
    "invalid",
    '{"kind":"complete","summary":"invented"}',
  ]);
  await assert.rejects(f.run(), SyntaxError);
  assert.equal(f.requests.length, 2);
});
test("provider failures are left to the quota router and durable recovery", async () => {
  const f = fixture([
    Object.assign(new Error("Provider unavailable"), { status: 503 }),
  ]);
  await assert.rejects(f.run(), /Provider unavailable/);
  assert.deepEqual(f.counts(), { charged: 1, metered: 0 });
});

test("cancellation during allowance reservation prevents the provider call", async () => {
  const controller = new AbortController();
  let requests = 0;
  const client: GeminiClient = {
    models: {
      generateContentStream: async () => {
        throw new Error("unused");
      },
      generateContent: async () => {
        requests++;
        throw new Error("must not run");
      },
    },
  };
  await assert.rejects(
    generateStructured({
      client,
      request: { model: "gemini-test", contents: "Read contacts" },
      schema,
      signal: controller.signal,
      beforeAttempt: () => {
        controller.abort(new Error("Stopped while reserving"));
      },
    }),
    /Stopped while reserving/,
  );
  assert.equal(requests, 0);
});

test("allowance exhaustion prevents the repair request", async () => {
  let attempts = 0;
  const client: GeminiClient = {
    models: {
      generateContentStream: async () => {
        throw new Error("unused");
      },
      generateContent: async () =>
        ({ text: "invalid" }) as GenerateContentResponse,
    },
  };
  await assert.rejects(
    generateStructured({
      client,
      request: { model: "gemini-test", contents: "Read contacts" },
      schema,
      signal: new AbortController().signal,
      beforeAttempt: () => {
        if (++attempts > 1) throw new Error("Model budget reached");
      },
    }),
    /Model budget reached/,
  );
  assert.equal(attempts, 2);
});
