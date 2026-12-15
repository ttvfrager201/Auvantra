import { z } from "zod";
import type { Json } from "../effects";
import type { Generation, Transport } from "./policy";
import { ProviderFault, unknownUsage, type Reply, type Usage } from "./types";

const detail = z.record(z.string(), z.json());
const fragment = z.object({
  content: z.string().nullish(),
  reasoning: z.string().nullish(),
  reasoning_details: z.array(detail).nullish(),
  tool_calls: z
    .array(
      z.object({
        index: z.number().int().min(0).max(127).optional(),
        id: z.string().nullish(),
        function: z
          .object({
            name: z.string().nullish(),
            arguments: z.string().nullish(),
          })
          .optional(),
      }),
    )
    .nullish(),
});
const count = z.number().int().nonnegative().safe().nullish();
const usage = z.object({
  prompt_tokens: count,
  completion_tokens: count,
  cost: z.number().nonnegative().finite().nullish(),
  prompt_tokens_details: z
    .object({ cached_tokens: count, cache_write_tokens: count })
    .nullish(),
  completion_tokens_details: z.object({ reasoning_tokens: count }).nullish(),
});
const packet = z.object({
  id: z.string().optional(),
  model: z.string().optional(),
  provider: z.string().nullish(),
  error: z.unknown().optional(),
  usage: usage.nullish(),
  choices: z
    .array(
      z.object({
        index: z.number().optional(),
        finish_reason: z.string().nullish(),
        message: fragment.optional(),
        delta: fragment.optional(),
      }),
    )
    .default([]),
});

function body(r: Generation) {
  const m = r.model;
  const cachePrefix =
    m.capabilities.cacheStatic ?? m.endpoint.toLowerCase() === "anthropic";
  return {
    model: m.id,
    max_tokens: m.outputTokens,
    stream: r.stream,
    provider: {
      only: [m.endpoint],
      allow_fallbacks: false,
      require_parameters: true,
      max_price: {
        prompt: m.ceiling.input / 1e6,
        completion: m.ceiling.output / 1e6,
        request: m.ceiling.request / 1e6,
      },
    },
    ...(m.effort ? { reasoning: { effort: m.effort } } : {}),
    ...(m.capabilities.cacheStatic && !r.messages.some((v) => v.cacheBoundary)
      ? { cache_control: { type: "ephemeral" } }
      : {}),
    messages: r.messages.map((v) => {
      const c =
        v.continuation &&
        typeof v.continuation === "object" &&
        !Array.isArray(v.continuation)
          ? v.continuation
          : {};
      return {
        role: v.role,
        content:
          v.cacheBoundary && cachePrefix
            ? [
                {
                  type: "text",
                  text: v.content,
                  cache_control: { type: "ephemeral" },
                },
              ]
            : v.content,
        ...(v.role === "tool" ? { tool_call_id: v.toolCallId } : {}),
        ...(v.role === "assistant"
          ? {
              reasoning_details: c.details,
              reasoning: c.reasoning,
              tool_calls: v.toolCalls?.map((t) => ({
                id: t.id,
                type: "function",
                function: { name: t.name, arguments: JSON.stringify(t.args) },
              })),
            }
          : {}),
      };
    }),
    ...(r.tools.length
      ? {
          tools: r.tools.map((t) => ({
            type: "function",
            function: {
              name: t.name,
              description: t.description,
              parameters: t.schema,
            },
          })),
        }
      : {}),
    ...(r.schema
      ? {
          response_format: {
            type: "json_schema",
            json_schema: { name: "result", strict: true, schema: r.schema },
          },
        }
      : {}),
  };
}
async function* events(res: Response) {
  if (!res.body) throw new ProviderFault("interrupted");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "",
    data: string[] = [],
    size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += value ?? "";
      for (let end; (end = buffer.indexOf("\n")) >= 0;) {
        const line = buffer.slice(0, end).replace(/\r$/, "");
        buffer = buffer.slice(end + 1);
        if (!line && data.length) {
          const payload = data.join("\n");
          data = [];
          size = 0;
          if (payload === "[DONE]") return;
          yield JSON.parse(payload);
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).trimStart());
          size += line.length;
        }
        if (size > 8_000_000) throw new ProviderFault("invalid");
      }
      if (buffer.length > 8_000_000) throw new ProviderFault("invalid");
      if (done) throw new ProviderFault("interrupted");
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function mergeDetails(
  parts: Record<string, Json>[],
  updates: Record<string, Json>[],
  stream: boolean,
) {
  for (const update of updates) {
    // Providers can interleave deltas for different signed reasoning blocks.
    const current = stream
      ? parts.find(
          (part) =>
            part.type === update.type &&
            (update.index !== undefined
              ? part.index === update.index
              : !!update.id && part.id === update.id),
        )
      : undefined;
    if (!current) {
      parts.push({ ...update });
      continue;
    }
    for (const [key, val] of Object.entries(update)) {
      if (
        typeof val === "string" &&
        typeof current[key] === "string" &&
        ["text", "data", "summary", "signature"].includes(key)
      )
        current[key] += val;
      else if (val !== null || current[key] === undefined) current[key] = val;
    }
  }
}
export function openRouterTransport(
  apiKey: string,
  send: typeof fetch = fetch,
): Transport {
  if (!apiKey) throw new Error("Missing OpenRouter credential");
  return {
    async generate(request, signal, onText) {
      let text = "",
        reasoning = "",
        finish = "",
        model: string | null = null,
        provider: string | null = null,
        id: string | null = null;
      let normalized: Usage = unknownUsage(),
        cost: number | null = null;
      const calls = new Map<
          number,
          { id: string; name: string; args: string }
        >(),
        details: Record<string, Json>[] = [];
      function accept(raw: unknown) {
        const p = packet.parse(raw);
        model = p.model ?? model;
        provider = p.provider ?? provider;
        id = p.id ?? id;
        if (p.error) throw new ProviderFault("interrupted");
        if (p.usage) {
          const u = p.usage;
          normalized = {
            input: u.prompt_tokens ?? null,
            output: u.completion_tokens ?? null,
            cacheRead: u.prompt_tokens_details?.cached_tokens ?? null,
            cacheWrite: u.prompt_tokens_details?.cache_write_tokens ?? null,
            reasoning: u.completion_tokens_details?.reasoning_tokens ?? null,
          };
          if (u.cost != null) {
            cost = Math.ceil(u.cost * 1e6);
            if (!Number.isSafeInteger(cost)) throw new ProviderFault("invalid");
          }
        }
        for (const c of p.choices) {
          if ((c.index ?? 0) !== 0) throw new ProviderFault("invalid");
          finish = c.finish_reason ?? finish;
          const f = c.delta ?? c.message;
          if (!f) continue;
          if (f.content) {
            text += f.content;
            onText?.(f.content);
          }
          reasoning += f.reasoning ?? "";
          mergeDetails(details, f.reasoning_details ?? [], request.stream);
          for (const [pos, t] of (f.tool_calls ?? []).entries()) {
            const i = t.index ?? pos,
              call = calls.get(i) ?? { id: "", name: "", args: "" };
            if (t.id) {
              if (call.id && call.id !== t.id)
                throw new ProviderFault("invalid");
              call.id = t.id;
            }
            call.name += t.function?.name ?? "";
            call.args += t.function?.arguments ?? "";
            calls.set(i, call);
          }
        }
      }
      try {
        signal.throwIfAborted();
        const res = await send(
          "https://openrouter.ai/api/v1/chat/completions",
          {
            method: "POST",
            redirect: "error",
            signal,
            headers: {
              Authorization: "Bearer " + apiKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body(request)),
          },
        );
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          if (res.status === 401 || res.status === 402)
            throw new ProviderFault("auth");
          if (res.status === 403) throw new ProviderFault("permission");
          if (res.status === 429 || res.status === 503)
            throw new ProviderFault(
              res.headers.has("retry-after") ? "unavailable" : "capacity",
            );
          if (res.status >= 500) throw new ProviderFault("unavailable");
          throw new ProviderFault("invalid");
        }
        if (request.stream) {
          for await (const p of events(res)) accept(p);
        } else accept(await res.json());
        signal.throwIfAborted();
        if (!finish || finish === "error")
          throw new ProviderFault("interrupted");
        const seen = new Set<string>();
        const toolCalls = [...calls.entries()]
          .sort(([a], [b]) => a - b)
          .map(([, c]) => {
            if (!c.id || !c.name || seen.has(c.id) || finish !== "tool_calls")
              throw new ProviderFault("invalid");
            seen.add(c.id);
            return { id: c.id, name: c.name, args: JSON.parse(c.args) as Json };
          });
        const reply: Reply = {
          text,
          toolCalls,
          finish,
          model,
          provider,
          executionId: id,
          usage: normalized,
          reportedMicros: cost,
        };
        if (details.length || reasoning)
          reply.continuation = {
            ...(details.length ? { details } : {}),
            ...(reasoning ? { reasoning } : {}),
          };
        return reply;
      } catch (e) {
        if (e instanceof ProviderFault)
          throw new ProviderFault(e.kind, e.unbilled, {
            executionId: id,
            provider,
            model,
          });
        if (signal.aborted)
          throw new ProviderFault(
            signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled",
          );
        throw new ProviderFault(
          e instanceof TypeError ? "connection" : "interrupted",
          false,
          { executionId: id, provider, model },
        );
      }
    },
  };
}
