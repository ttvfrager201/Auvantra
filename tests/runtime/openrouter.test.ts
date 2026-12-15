import test from "node:test";
import assert from "node:assert/strict";
import { openRouterTransport } from "../../src/lib/runtime/gateway/openrouter";
import { ProviderFault } from "../../src/lib/runtime/gateway/types";
import { fakeModel } from "./fixtures/gateway";
import type { Generation } from "../../src/lib/runtime/gateway/policy";
const request: Generation = {
  model: { ...fakeModel("native"), effort: "low" },
  messages: [{ role: "user", content: "fixture" }],
  tools: [
    {
      name: "lookup",
      description: "look up a record",
      schema: { type: "object" },
    },
  ],
  stream: false,
};
const details = [
  { type: "reasoning.encrypted", id: "r", index: 0, data: "opaque" },
  {
    type: "reasoning.text",
    id: "s",
    index: 1,
    text: "fragment",
    signature: "sig",
  },
];
const native = {
  id: "call-123",
  type: "function",
  function: { name: "lookup", arguments: '{"id":2}' },
};
test("Static prefix is marked on the wire and dynamic turns stay outside the breakpoint", async () => {
  const bodies: Record<string, any>[] = [];
  const transport = openRouterTransport("fake", async (_url, opts) => {
    bodies.push(JSON.parse(String(opts?.body)));
    return Response.json({
      choices: [{ finish_reason: "stop", message: { content: "ok" } }],
      usage: {
        prompt_tokens: 70,
        prompt_tokens_details: { cached_tokens: bodies.length === 2 ? 45 : 0 },
      },
    });
  });
  for (const content of ["first", "second"]) {
    const reply = await transport.generate(
      {
        ...request,
        model: { ...request.model, endpoint: "anthropic" },
        messages: [
          { role: "system", content: "stable instructions" },
          { role: "user", content: "verified inventory", cacheBoundary: true },
          { role: "user", content },
        ],
      },
      new AbortController().signal,
    );
    assert.equal(reply.usage.cacheRead, content === "first" ? 0 : 45);
  }
  assert.deepEqual(
    bodies[0].messages.slice(0, 2),
    bodies[1].messages.slice(0, 2),
  );
  assert.deepEqual(bodies[1].messages[1].content[0].cache_control, {
    type: "ephemeral",
  });
  assert.equal(bodies[1].messages[2].content, "second");
  assert.deepEqual(bodies[0].tools, bodies[1].tools);
});
test("Native tool-call IDs and reasoning continuation survive normalization and the next request", async () => {
  const bodies: Record<string, any>[] = [];
  const transport = openRouterTransport("fake", async (_url, opts) => {
    bodies.push(JSON.parse(String(opts?.body)));
    return Response.json({
      id: "gen",
      model: "actual",
      provider: "endpoint",
      choices: [
        {
          message: {
            content: null,
            tool_calls: [native],
            reasoning_details: details,
          },
          finish_reason: "tool_calls",
        },
      ],
      usage: {
        cost: 0.000003,
        prompt_tokens: 10,
        completion_tokens: 6,
        completion_tokens_details: { reasoning_tokens: 4 },
      },
    });
  });
  const r = await transport.generate(request, new AbortController().signal);
  assert.equal(r.toolCalls[0].id, native.id);
  assert.equal(r.model, "actual");
  assert.equal(r.reportedMicros, 3);
  await transport.generate(
    {
      ...request,
      messages: [
        ...request.messages,
        {
          role: "assistant",
          content: r.text,
          toolCalls: r.toolCalls,
          continuation: r.continuation,
        },
        { role: "tool", content: "authorized result", toolCallId: native.id },
      ],
    },
    new AbortController().signal,
  );
  assert.deepEqual(bodies[1].messages[1].tool_calls, [native]);
  assert.deepEqual(bodies[1].messages[1].reasoning_details, details);
  assert.equal(bodies[1].messages[2].tool_call_id, native.id);
  assert.equal(bodies[0].provider.allow_fallbacks, false);
  assert.deepEqual(bodies[0].reasoning, { effort: "low" });
  assert.equal(bodies[0].usage, undefined);
});
test("Streaming reassembles split calls, preserves signed metadata, and rejects interrupted responses", async () => {
  const frame = (value: unknown) =>
    "data: " + JSON.stringify(value) + "\r\n\r\n";
  const stream =
    ": keepalive\r\n\r\n" +
    frame({
      model: "native",
      choices: [
        {
          delta: {
            content: "text",
            reasoning_details: [{ ...details[0], data: "opa" }],
            tool_calls: [
              {
                index: 0,
                id: native.id,
                function: { name: "look", arguments: '{"id":' },
              },
            ],
          },
        },
      ],
    }) +
    frame({
      choices: [
        {
          delta: {
            reasoning_details: [{ ...details[0], data: "que" }, details[1]],
            tool_calls: [
              { index: 0, function: { name: "up", arguments: "2}" } },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    }) +
    frame({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 4 } });
  const t = (text: string) =>
    openRouterTransport(
      "fake",
      async () =>
        new Response(
          new ReadableStream({
            start(c) {
              const bytes = new TextEncoder().encode(text);
              for (let i = 0; i < bytes.length; i += 7)
                c.enqueue(bytes.slice(i, i + 7));
              c.close();
            },
          }),
        ),
    );
  let partial = "";
  const g = { ...request, stream: true },
    signal = new AbortController().signal;
  const r = await t(stream + "data: [DONE]\r\n\r\n").generate(
    g,
    signal,
    (d) => {
      partial += d;
    },
  );
  assert.equal(partial, "text");
  assert.equal(r.toolCalls[0].name, "lookup");
  assert.deepEqual(r.toolCalls[0].args, { id: 2 });
  assert.deepEqual(r.continuation, { details });
  assert.equal(r.usage.output, 4);
  for (const tail of ["", frame({ error: { message: "capacity" } })])
    await assert.rejects(t(stream + tail).generate(g, signal), ProviderFault);
});
