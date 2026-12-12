import { z } from "zod";
import type { Queries } from "../db";
import type { ChatInput, Message, Tool, Tier, Usage } from "./types";
const amount = z.number().int().nonnegative().safe();
const positive = amount.positive();
const effort = z.enum(["none", "minimal", "low", "medium", "high", "xhigh"]);
const price = z.strictObject({
  input: amount,
  output: amount,
  cacheRead: amount,
  cacheWrite: amount,
  request: amount,
});
const model = z
  .strictObject({
    id: z.string().min(1),
    endpoint: z.string().min(1),
    contextTokens: positive,
    outputTokens: positive,
    framingTokens: positive,
    capabilities: z.strictObject({
      tools: z.boolean(),
      structured: z.boolean(),
      stream: z.boolean(),
      cacheStatic: z.boolean().optional(),
      efforts: z.array(effort),
    }),
    effort: effort.optional(),
    rates: price.nullable(),
    ceiling: price,
  })
  .refine(
    (m) =>
      m.outputTokens < m.contextTokens &&
      (!m.effort || m.capabilities.efforts.includes(m.effort)) &&
      (!m.rates ||
        Object.keys(m.rates).every(
          (k) =>
            m.rates![k as keyof typeof m.rates] <=
            m.ceiling[k as keyof typeof m.ceiling],
        )),
    "Invalid context window, effort or price ceiling",
  );
export const configuration = z.strictObject({
  integrationRates: z.record(z.string(), amount).optional(),
  pricingVersion: z.string().min(1),
  tiers: z.strictObject({
    haiku: z.array(model).min(1).max(2),
    sonnet: z.array(model).min(1).max(2),
  }),
  failuresForEscalation: positive,
  maxAttempts: positive.max(4),
  capacityRetries: amount.max(1),
  purchaseFeeBps: amount.max(10000),
  timeoutMs: positive.max(2147483647),
});
export const budgetSchema = z.strictObject({
  orgPeriodMicros: amount,
  defaultRunMicros: amount,
  unpricedToolBoundMicros: amount,
});
export type Model = z.infer<typeof model>;
export type Config = z.infer<typeof configuration>;
export async function loadPolicy(db: Queries, org: string, version?: number) {
  const [row] = await db.query<{
    version: number;
    policy: unknown;
    budgets: unknown;
  }>(
    `select version,policy,budgets from public.rt_routing_policy
    where org_id=$1 and ($2::int is null or version=$2) order by version desc limit 1`,
    [org, version ?? null],
  );
  if (!row) throw new Error("Runtime routing policy unavailable");
  return {
    version: row.version,
    config: configuration.parse(row.policy),
    budgets: budgetSchema.parse(row.budgets),
  };
}
export function tierFor(input: ChatInput, config: Config): Tier {
  if (["compile", "planning", "ambiguous"].includes(input.purpose))
    return "sonnet";
  const p = input.progress;
  if (
    p &&
    p.validationFailures >= config.failuresForEscalation &&
    (p.stalled || input.risk === "high")
  )
    return "sonnet";
  return input.purpose === "recovery" && p?.stalled && p.verifiedSteps > 0
    ? "sonnet"
    : "haiku";
}
export interface Generation {
  messages: Message[];
  tools: Tool[];
  schema?: ChatInput["schema"];
  stream: boolean;
  model: Model;
}
export interface Transport {
  generate(
    request: Generation,
    signal: AbortSignal,
    onText?: (delta: string) => void,
  ): Promise<import("./types").Reply>;
}
export function fits(m: Model, r: ChatInput) {
  return (
    (!r.tools?.length || m.capabilities.tools) &&
    (!r.schema || m.capabilities.structured) &&
    (!r.stream || m.capabilities.stream)
  );
}
function integer(n: bigint) {
  const v = Number(n);
  if (!Number.isSafeInteger(v) || v < 0)
    throw new Error("Invalid monetary amount");
  return v;
}
export function fee(n: number, bps: number) {
  return integer((BigInt(n) * BigInt(bps) + 9999n) / 10000n);
}
function charge(parts: [number, number][], fixed: number) {
  return integer(
    BigInt(fixed) +
      (parts.reduce(
        (s, [tokens, rate]) => s + BigInt(tokens) * BigInt(rate),
        0n,
      ) +
        999999n) /
        1000000n,
  );
}
export function quote(req: Generation, bps: number) {
  const { model: m } = req;
  // UTF-8 byte upper bound plus configured provider framing per message/tool.
  const input =
    2 *
      Buffer.byteLength(
        JSON.stringify([req.messages, req.tools, req.schema ?? null]),
      ) +
    m.framingTokens * (1 + req.messages.length + req.tools.length);
  if (input + m.outputTokens > m.contextTokens) return null;
  const upper = charge(
    [
      [
        input,
        Math.max(m.ceiling.input, m.ceiling.cacheRead, m.ceiling.cacheWrite),
      ],
      [m.outputTokens, m.ceiling.output],
    ],
    m.ceiling.request,
  );
  return {
    upper: integer(BigInt(upper) + BigInt(fee(upper, bps))),
    tokens: input + m.outputTokens,
  };
}
// Keep ranked, independently optional declarations whole. The final dispatch still
// reserves its full quote, including framing, output allowance and purchase fees.
export function fitRanked<T>(
  candidates: T[],
  model: Model,
  purchaseFeeBps: number,
  cap: number,
  generation: (selected: T[]) => Omit<Generation, "model">,
): T[] {
  const selected: T[] = [];
  for (const candidate of candidates) {
    const trial = [...selected, candidate];
    const bound = quote({ ...generation(trial), model }, purchaseFeeBps);
    if (bound && bound.upper <= cap) selected.push(candidate);
  }
  return selected;
}
export function estimate(m: Model, u: Usage): number | null {
  const p = m.rates;
  if (!p || u.input === null || u.output === null) return null;
  if (
    (u.cacheRead === null && p.cacheRead !== p.input) ||
    (u.cacheWrite === null && p.cacheWrite !== p.input)
  )
    return null;
  const read = u.cacheRead ?? 0,
    write = u.cacheWrite ?? 0;
  if (
    read + write > u.input ||
    (u.reasoning !== null && u.reasoning > u.output)
  )
    return null;
  return charge(
    [
      [u.input - read - write, p.input],
      [read, p.cacheRead],
      [write, p.cacheWrite],
      [u.output, p.output],
    ],
    p.request,
  );
}
