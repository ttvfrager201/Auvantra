import "server-only";
import { reserveModelSpend } from "./model-accounting";
import { z } from "zod";
import { AppError } from "./security";
import type {
  Content,
  FunctionCall,
  ModelClient,
  ModelRequest,
  ModelResult,
  ModelUsage,
  Part,
} from "./model-protocol";

const effort = z.enum(["low", "medium", "high"]).optional();
const usageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative(),
  completion_tokens: z.number().int().nonnegative(),
  total_tokens: z.number().int().nonnegative(),
  cost: z.number().nonnegative().nullish(),
  prompt_tokens_details: z
    .object({ cached_tokens: z.number().int().nonnegative().nullish() })
    .nullish(),
  completion_tokens_details: z
    .object({ reasoning_tokens: z.number().int().nonnegative().nullish() })
    .nullish(),
});
const fragment = z.object({
  content: z.string().nullish(),
  tool_calls: z
    .array(
      z.object({
        index: z.number().int().min(0).max(63).optional(),
        id: z.string().nullish(),
        function: z
          .object({
            name: z.string().nullish(),
            arguments: z.string().nullish(),
          })
          .nullish(),
      }),
    )
    .nullish(),
});
const packet = z.object({
  id: z.string().optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  error: z.unknown().optional(),
  usage: usageSchema.nullish(),
  choices: z
    .array(
      z.object({
        delta: fragment.optional(),
        message: fragment.optional(),
        finish_reason: z.string().nullish(),
      }),
    )
    .default([]),
});
function messages(contents: string | Content[]) {
  if (typeof contents === "string")
    return [{ role: "user", content: contents }];
  const output: Record<string, unknown>[] = [];
  let pending: FunctionCall[] = [];
  for (const entry of contents) {
    const parts = (entry.parts || []).filter((p) => !p.thought);
    const content = parts.map((p) => p.text || "").join("");
    if (entry.role === "model") {
      pending = parts.flatMap((p) =>
        p.functionCall
          ? [
              {
                ...p.functionCall,
                id: p.functionCall.id || crypto.randomUUID(),
              },
            ]
          : [],
      );
      output.push({
        role: "assistant",
        content: content || null,
        ...(pending.length && {
          tool_calls: pending.map((c) => ({
            id: c.id,
            type: "function",
            function: { name: c.name, arguments: JSON.stringify(c.args || {}) },
          })),
        }),
      });
    } else {
      for (const { functionResponse: r } of parts) {
        if (!r) continue;
        const index = pending.findIndex((c) =>
          r.id ? c.id === r.id : c.name === r.name,
        );
        if (index < 0)
          throw new Error("Unmatched tool receipt in model history");
        output.push({
          role: "tool",
          tool_call_id: pending.splice(index, 1)[0].id,
          content: JSON.stringify(r.response || {}),
        });
      }
      if (content) output.push({ role: "user", content });
    }
  }
  return output;
}

async function* packets(response: Response, stream: boolean) {
  if (!stream) {
    yield packet.parse(await response.json());
    return;
  }
  if (!response.body) throw new Error("Missing model stream");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += value || "";
      for (let end; (end = buffer.indexOf("\n")) >= 0;) {
        const line = buffer.slice(0, end).trimEnd();
        buffer = buffer.slice(end + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return;
        yield packet.parse(JSON.parse(data));
      }
      if (buffer.length > 1000000) throw new Error("Oversized model stream");
      if (done) throw new Error("Interrupted model stream");
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function openRouterGateway(
  env: Record<string, string | undefined>,
  transport = fetch,
  reserve = reserveModelSpend,
) {
  const key = env.OPENROUTER_API_KEY;
  if (!key)
    throw new AppError("Configure OPENROUTER_API_KEY on the backend.", 503);
  const routine = env.OPENROUTER_ROUTINE_MODEL || "anthropic/claude-haiku-4.5";
  const advanced =
    env.OPENROUTER_ADVANCED_MODEL || "anthropic/claude-sonnet-4.6";
  const reasoning = effort.parse(env.OPENROUTER_REASONING_EFFORT || undefined);
  let lastModel = routine;
  async function* generate(
    input: ModelRequest,
    stream: boolean,
  ): AsyncGenerator<ModelResult> {
    input.config?.abortSignal?.throwIfAborted();
    const config = input.config || {};
    const model = input.model === advanced ? advanced : routine;
    const tools = config.tools?.flatMap((t) => t.functionDeclarations || []);
    const fallback = env.OPENROUTER_GEMINI_FALLBACK_MODEL;
    if (fallback && !/^google\/gemini-[\w.-]+$/.test(fallback))
      throw new Error("Invalid Gemini fallback model ID");
    const signal = AbortSignal.timeout(config.httpOptions?.timeout || 45000);
    const promptPrice = Number(env.OPENROUTER_MAX_INPUT_PER_MILLION || "3");
    const completionPrice = Number(
      env.OPENROUTER_MAX_OUTPUT_PER_MILLION || "15",
    );
    if (
      ![promptPrice, completionPrice].every((n) => Number.isFinite(n) && n > 0)
    )
      throw new Error("Invalid OpenRouter price ceiling");
    const maxTokens = config.maxOutputTokens || 2048;
    const promptBound = Buffer.byteLength(JSON.stringify(input)) + 2048;
    const history = messages(input.contents);
    const settle = await reserve(
      (promptBound * promptPrice + maxTokens * completionPrice) / 1e6,
    );
    const response = await transport(
      "https://openrouter.ai/api/v1/chat/completions",
      {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        signal: config.abortSignal
          ? AbortSignal.any([config.abortSignal, signal])
          : signal,
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          ...(fallback && { models: [model, fallback] }),
          messages: [
            ...(config.systemInstruction
              ? [{ role: "system", content: config.systemInstruction }]
              : []),
            ...history,
          ],
          provider: {
            require_parameters: true,
            max_price: { prompt: promptPrice, completion: completionPrice },
          },
          max_tokens: config.maxOutputTokens || 2048,
          stream,
          ...(stream && { stream_options: { include_usage: true } }),
          ...(reasoning &&
            model === advanced && {
              reasoning: { effort: reasoning, exclude: true },
            }),
          ...(tools?.length && {
            tools: tools.map((t) => ({
              type: "function",
              function: {
                name: t.name,
                description: t.description,
                parameters: t.parametersJsonSchema,
              },
            })),
          }),
          ...(config.responseJsonSchema
            ? {
                response_format: {
                  type: "json_schema",
                  json_schema: {
                    name: "decision",
                    schema: config.responseJsonSchema,
                  },
                },
              }
            : config.responseMimeType === "application/json"
              ? { response_format: { type: "json_object" } }
              : {}),
        }),
      },
    );
    if (!response.ok) {
      if ([400, 401, 402, 403, 404, 422, 429].includes(response.status))
        await settle(0);
      throw new AppError(
        "Model provider returned HTTP " + response.status,
        response.status,
      );
    }
    const calls = new Map<number, { id: string; name: string; args: string }>();
    let finish: string | undefined,
      usage: ModelUsage | undefined,
      generationId: string | undefined,
      upstream: string | undefined,
      actualModel = model;
    for await (const event of packets(response, stream)) {
      if (event.error) throw new Error("Model provider interrupted generation");
      generationId = event.id || generationId;
      upstream = event.provider || upstream;
      actualModel = event.model || actualModel;
      if (event.usage) {
        const u = event.usage,
          thoughts = u.completion_tokens_details?.reasoning_tokens || 0;
        usage = {
          promptTokenCount: u.prompt_tokens,
          candidatesTokenCount: Math.max(0, u.completion_tokens - thoughts),
          thoughtsTokenCount: thoughts,
          totalTokenCount: u.total_tokens,
          cachedContentTokenCount: u.prompt_tokens_details?.cached_tokens || 0,
          provider: "openrouter",
          upstreamProvider: upstream,
          generationId,
          costUsd: u.cost ?? undefined,
          escalated: model === advanced,
        };
      }
      const choice = event.choices[0],
        delta = choice?.delta || choice?.message;
      if (choice?.finish_reason) finish = choice.finish_reason;
      if (delta?.content)
        yield {
          text: delta.content,
          candidates: [
            { content: { role: "model", parts: [{ text: delta.content }] } },
          ],
        };
      for (const [i, part] of (delta?.tool_calls || []).entries()) {
        const index = part.index ?? i;
        const call = calls.get(index) || { id: "", name: "", args: "" };
        if (part.id) call.id = part.id;
        call.name += part.function?.name || "";
        call.args += part.function?.arguments || "";
        if (call.args.length > 64000)
          throw new Error("Oversized model tool arguments");
        calls.set(index, call);
      }
    }
    if (usage?.costUsd !== undefined) await settle(usage.costUsd);
    if (!finish) throw new Error("Incomplete model response");
    const parts: Part[] = [];
    if (finish === "length" && calls.size) finish = "incomplete_tool_call";
    if (finish === "tool_calls" || finish === "stop") {
      for (const c of calls.values()) {
        if (!c.name || !c.id) throw new Error("Incomplete model tool call");
        parts.push({
          functionCall: {
            id: c.id,
            name: c.name,
            args: z.record(z.string(), z.unknown()).parse(JSON.parse(c.args)),
          },
        });
      }
    }
    lastModel = actualModel;
    yield {
      modelVersion: actualModel,
      usageMetadata: usage,
      candidates: [
        {
          finishReason:
            finish === "length"
              ? "MAX_TOKENS"
              : ["tool_calls", "stop"].includes(finish)
                ? "STOP"
                : "BLOCKED",
          content: { role: "model", parts },
        },
      ],
    };
  }
  const client: ModelClient = {
    advancedModel: advanced,
    models: {
      generateContentStream: async (input) => generate(input, true),
      async generateContent(input) {
        let final: ModelResult = {},
          text = "";
        const parts: Part[] = [];
        for await (const chunk of generate(input, false)) {
          final = chunk;
          text += chunk.text || "";
          parts.push(...(chunk.candidates?.[0]?.content?.parts || []));
        }
        return {
          ...final,
          text,
          candidates: [
            { ...final.candidates?.[0], content: { role: "model", parts } },
          ],
        };
      },
    },
  };
  return {
    client,
    get model() {
      return lastModel;
    },
  };
}
