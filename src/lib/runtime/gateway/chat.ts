import { runtimeLog } from "../telemetry";
import { validateToolArguments } from "../../workflows/tool-contract";
import type { Db, Queries } from "../db";
import type { Lease } from "../store";
import { hash, type Json } from "../effects";
import {
  dispatchMark,
  existing,
  fenced,
  observe,
  reserve,
  type Identity,
  type Observation,
  type Policy,
} from "./accounting";
import {
  estimate,
  fee,
  fits,
  loadPolicy,
  quote,
  tierFor,
  type Generation,
  type Transport,
} from "./policy";
import {
  BudgetExhausted,
  OutcomeUnknown,
  ProviderFault,
  unknownUsage,
  type Answer,
  type ChatInput,
  type Message,
  type Tier,
} from "./types";

export interface Boundary {
  db: Db;
  lease: Lease;
  node: string;
  transport: Transport;
  signal?: AbortSignal;
  capMicros?: number;
  singleAttempt?: boolean;
  policy?: Policy;
  beforeReserve?(tx: Queries): Promise<void>;
  onText?: (s: string) => void;
}

async function generate(b: Boundary, g: Generation, signal: AbortSignal) {
  signal.throwIfAborted();
  let abort!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () =>
      reject(
        new ProviderFault(
          signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled",
        ),
      );
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([
      b.transport.generate(g, signal, (delta) => {
        if (!signal.aborted && g.stream) b.onText?.(delta);
      }),
      interrupted,
    ]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
async function attempt(
  b: Boundary,
  i: Identity,
  p: Policy,
  tier: Tier,
  g: Generation,
) {
  b.signal?.throwIfAborted();
  const bound = quote(g, p.config.purchaseFeeBps);
  if (!bound)
    throw new BudgetExhausted("The request exceeds the model context limit");
  if (b.capMicros !== undefined && bound.upper > b.capMicros)
    throw new BudgetExhausted(
      "The estimated maximum charge exceeds the operation spending cap",
    );
  const dispatchHash = hash(JSON.parse(JSON.stringify(g)) as Json);
  const a = await fenced(b.db, b.lease, async (tx) => {
    await b.beforeReserve?.(tx);
    return reserve(tx, b.lease, i, p, {
      kind: "model",
      upper: bound.upper,
      tokens: bound.tokens,
      model: g.model.id,
      tier,
      dispatchHash,
      endpoint: g.model.endpoint,
      cap: b.capMicros,
    });
  });
  // Reconstruct the same choice after budget degradation or a fallback.
  if (
    a.dispatch_hash !== dispatchHash ||
    a.requested_model !== g.model.id ||
    a.endpoint !== g.model.endpoint ||
    a.tier !== tier ||
    Number(a.upper_micros) !== bound.upper
  )
    return null;
  if (a.outcome) return a.outcome;
  if (a.state === "released") throw new ProviderFault("cancelled", true);
  if (a.state !== "reserved") throw new OutcomeUnknown();
  const permission = await fenced(b.db, b.lease, async (tx) => {
    let stoppedByBudget = false;
    if (!b.signal?.aborted) {
      try {
        return (await dispatchMark(tx, a)) ? "send" : "uncertain";
      } catch (e) {
        if (!(e instanceof BudgetExhausted)) throw e;
        stoppedByBudget = true;
      }
    }
    const released = await tx.query(
      "update public.rt_spend_attempts set state='released',actual_micros=0 where org_id=$1 and id=$2 and state='reserved' returning id",
      [a.org_id, a.id],
    );
    if (!released.length) return "uncertain";
    await tx.query("select public.rt_credit($1,$2,0)", [a.org_id, a.id]);
    return stoppedByBudget ? "budget" : "cancelled";
  });
  if (permission === "budget") throw new BudgetExhausted();
  if (permission === "cancelled") throw new ProviderFault("cancelled", true);
  if (permission !== "send") throw new OutcomeUnknown();
  const timer = AbortSignal.timeout(p.config.timeoutMs);
  const signal = b.signal ? AbortSignal.any([b.signal, timer]) : timer;
  let observation: Observation;
  const modelStart = performance.now();
  try {
    signal.throwIfAborted();
    const reply = await generate(b, g, signal);
    const cost =
      reply.reportedMicros ??
      (reply.model === g.model.id ? estimate(g.model, reply.usage) : null);
    const provenance =
      reply.reportedMicros !== null
        ? "reported"
        : cost === null
          ? "unknown"
          : "estimated";
    const answer: Answer = {
      ...reply,
      costMicros: cost,
      costProvenance: provenance,
      attemptId: a.id,
    };
    observation = {
      answer,
      usage: reply.usage,
      cost,
      provenance,
      fee: cost === null ? null : fee(cost, p.config.purchaseFeeBps),
      executionId: reply.executionId,
      model: reply.model,
      provider: reply.provider,
    };
  } catch (e) {
    const fault =
      e instanceof ProviderFault
        ? e
        : new ProviderFault(signal.aborted ? "cancelled" : "connection");
    observation = {
      ...fault.observation,
      fault: fault.kind,
      unbilled: fault.unbilled,
      cost: fault.unbilled ? 0 : null,
      fee: fault.unbilled ? 0 : null,
      provenance: fault.unbilled ? "unbilled" : "unknown",
      usage: unknownUsage(),
    };
  }
  const modelMs = performance.now() - modelStart;
  runtimeLog({
    event: "provider_latency",
    org: b.lease.org_id,
    run: b.lease.id,
    attempt: b.lease.attempt,
    operation: "model",
    ms: modelMs,
    ok: !observation.fault,
  });
  await fenced(b.db, b.lease, async (tx) => {
    await observe(tx, a, observation);
    await tx.query(
      `insert into public.rt_events(org_id,run_id,type,data) select $1,$2,'timing',$3 where (select count(*) from public.rt_events where org_id=$1 and run_id=$2 and type='timing')<256`,
      [
        b.lease.org_id,
        b.lease.id,
        JSON.stringify({
          stage: "model",
          ms: Math.round(modelMs * 100) / 100,
          ok: !observation.fault,
        }),
      ],
    );
  });
  return observation;
}
function valid(r: ChatInput, a: Answer) {
  if (!r.schema) return ["stop", "tool_calls"].includes(a.finish);
  if (a.finish !== "stop" || a.toolCalls.length) return false;
  try {
    const value = JSON.parse(a.text);
    if (
      r.schema.type === "object" &&
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    )
      validateToolArguments(r.schema, value);
    else
      validateToolArguments(
        {
          type: "object",
          properties: { value: r.schema },
          required: ["value"],
        },
        { value },
      );
    return true;
  } catch {
    return false;
  }
}
// Each ordinal owns one durable dispatch permission, even across worker replacement.
export async function chat(b: Boundary, r: ChatInput): Promise<Answer> {
  const digest = hash(JSON.parse(JSON.stringify(r)) as Json);
  const identity = { node: b.node, operation: r.operation, ordinal: 1, digest };
  const first = await existing(b.db, b.lease, identity);
  const p =
    b.policy && (!first || b.policy.version === first.policy_version)
      ? b.policy
      : await loadPolicy(b.db, b.lease.org_id, first?.policy_version);
  let tier = tierFor(r, p.config),
    modelIndex = 0,
    repairs = 0,
    capacityRetries = 0;
  let fallbackCeiling: number | undefined;
  const messages: Message[] = [...r.messages];
  for (
    let ordinal = 1;
    ordinal <= (b.singleAttempt ? 1 : p.config.maxAttempts);
    ordinal++
  ) {
    const i = { ...identity, ordinal };
    let result: Observation | null = null;
    let rejection = new BudgetExhausted(
      "No configured endpoint supports this request",
    );
    const variants: [Tier, boolean, boolean][] = [[tier, false, false]];
    if (!r.optional) {
      if (tier === "sonnet") variants.push(["haiku", false, false]);
      if (r.tools?.some((t) => t.optional))
        variants.push(["haiku", true, false]);
      if (r.optionalContext?.length) variants.push(["haiku", true, true]);
    }
    for (const [candidate, prune, compact] of variants) {
      const model = p.config.tiers[candidate][modelIndex];
      const tools = (r.tools ?? []).filter((t) => !prune || !t.optional);
      if (!model || !fits(model, { ...r, tools })) continue;
      try {
        const generation = {
          model,
          tools,
          schema: r.schema,
          stream: !!r.stream,
          messages: [
            ...(compact ? [] : (r.optionalContext ?? [])),
            ...messages,
          ],
        };
        const bound = quote(generation, p.config.purchaseFeeBps);
        if (!bound) {
          rejection = new BudgetExhausted(
            "The request exceeds the model context limit",
          );
          continue;
        }
        if (fallbackCeiling !== undefined && bound.upper > fallbackCeiling)
          continue;
        result = await attempt(b, i, p, candidate, generation);
        if (result?.fault === "capacity") fallbackCeiling = bound.upper;
        if (result) {
          tier = candidate;
          break;
        }
      } catch (e) {
        if (!(e instanceof BudgetExhausted)) throw e;
        rejection = e;
      }
    }
    if (!result) throw rejection;
    if (result.fault) {
      if (result.fault === "capacity") {
        if (capacityRetries++ < p.config.capacityRetries) continue;
        if (modelIndex + 1 < p.config.tiers[tier].length) {
          modelIndex++;
          continue;
        }
      }
      throw new ProviderFault(result.fault, !!result.unbilled);
    }
    const a = result.answer;
    if (!a) throw new OutcomeUnknown();
    if (valid(r, a)) return a;
    if (b.singleAttempt || !r.schema || repairs++)
      throw new ProviderFault("invalid");
    messages.push(
      { role: "assistant", content: a.text, continuation: a.continuation },
      {
        role: "user",
        content:
          "Return the requested JSON value matching the original schema.",
      },
    );
    if (
      tier === "haiku" &&
      (r.progress?.validationFailures ?? 0) + 1 >=
        p.config.failuresForEscalation
    )
      tier = "sonnet";
    modelIndex = 0;
    fallbackCeiling = undefined;
  }
  throw new Error("Model attempt limit reached");
}

export async function operationPolicy(b: Boundary, operation: string) {
  const [saved] = await b.db.query<{ policy_version: number }>(
    "select policy_version from public.rt_spend_attempts where org_id=$1 and run_id=$2 and node_id=$3 and operation=$4 and ordinal=1",
    [b.lease.org_id, b.lease.id, b.node, operation],
  );
  return loadPolicy(b.db, b.lease.org_id, saved?.policy_version);
}
