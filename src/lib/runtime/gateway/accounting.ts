import { flushTimings } from "../timing";
import type { Db, Queries } from "../db";
import { lockLease, type Lease } from "../store";
import { tokenCredits } from "../../usage-reservations";
import { workCreditPolicy } from "../../work-credit-policy";
import planLimits from "./plan-spending.json";
import {
  BudgetExhausted,
  unknownUsage,
  type Answer,
  type Fault,
  type Usage,
} from "./types";
import type { loadPolicy } from "./policy";

export type Policy = Awaited<ReturnType<typeof loadPolicy>>;
export interface Attempt {
  id: string;
  org_id: string;
  run_id: string;
  node_id: string;
  state: "reserved" | "dispatched" | "observed" | "released";
  dispatch_hash: string;
  estimated_tool_micros: string | null;
  actual_micros: string | null;
  request_hash: string;
  requested_model: string | null;
  tier: "haiku" | "sonnet" | null;
  policy_version: number;
  kind: "model" | "tool";
  endpoint: string;
  upper_micros: string;
  credit_policy: ReturnType<typeof workCreditPolicy>;
  outcome: Observation | null;
}
export interface Observation {
  answer?: Answer;
  fault?: Fault;
  usage: Usage;
  cost: number | null;
  fee: number | null;
  provenance: "reported" | "estimated" | "unknown" | "unbilled";
  executionId?: string | null;
  model?: string | null;
  provider?: string | null;
  unbilled?: boolean;
}
export interface Identity {
  node: string;
  operation: string;
  ordinal: number;
  digest: string;
}
export interface Prices {
  kind: "model" | "tool";
  upper: number;
  tokens: number;
  model?: string;
  tier?: "haiku" | "sonnet";
  endpoint: string;
  write?: boolean;
  cap?: number;
  dispatchHash?: string;
  estimatedTool?: number;
}
export async function existing(tx: Queries, l: Lease, i: Identity) {
  const [a] = await tx.query<Attempt>(
    "select * from public.rt_spend_attempts where org_id=$1 and run_id=$2 and node_id=$3 and operation=$4 and ordinal=$5",
    [l.org_id, l.id, i.node, i.operation, i.ordinal],
  );
  if (a && a.request_hash !== i.digest)
    throw new Error("Operation identity changed");
  return a as Attempt | undefined;
}
function credits(
  p: Attempt["credit_policy"],
  model: string | null,
  tokens: number,
) {
  return Math.ceil(
    (tokens * (model ? (p.definition.modelMultipliers[model] ?? 1) : 1)) /
      p.definition.tokensPerCredit,
  );
}
// Caller holds the lease row. One org lock covers competing runs and billing-period rollover.
export async function reserve(
  tx: Queries,
  l: Lease,
  i: Identity,
  p: Policy,
  v: Prices,
) {
  const saved = await existing(tx, l, i);
  if (saved) return saved;
  const [isolation] = await tx.query<{ ok: boolean }>(
    "select current_setting('transaction_isolation')='read committed' as ok",
  );
  if (!isolation.ok)
    throw new Error("Spend reservations require READ COMMITTED");
  await tx.query("select pg_advisory_xact_lock(hashtextextended($1,7832))", [
    l.org_id,
  ]);
  const [current] = await tx.query<{
    org_limit: string;
    run_limit: string;
    plan: keyof typeof planLimits;
    sponsored: boolean;
  }>(
    `select budgets->>'orgPeriodMicros' org_limit,budgets->>'defaultRunMicros' run_limit,(public.ai_current_plan($1)).id plan,
      exists(select 1 from public.rt_evaluations where org_id=$1 and run_id=$2) sponsored
      from public.rt_routing_policy where org_id=$1 order by version desc limit 1`,
    [l.org_id, l.id],
  );
  const ceiling = Object.hasOwn(planLimits, current.plan)
    ? planLimits[current.plan]
    : undefined;
  if (!ceiling && !current.sponsored)
    throw new BudgetExhausted(
      "The subscription has no configured spending limits",
    );
  const [room] = await tx.query<{
    run_ok: boolean;
    period_ok: boolean;
    period: string;
    plan: string;
  }>(
    `
    with period as (select public.rt_period($1) as start),
    spend as (select run_id,period_start,coalesce(actual_micros,upper_micros) amount from public.rt_spend_attempts a where org_id=$1 and a.sponsored=(exists(select 1 from public.rt_evaluations e where e.org_id=$1 and e.run_id=$2))
      union all select run_id,created_at::date,cost_micros from public.rt_usage_ledger where org_id=$1 and event_kind='legacy' and not exists(select 1 from public.rt_evaluations e where e.org_id=$1 and e.run_id=$2))
    select period.start::text period,(public.ai_current_plan($1)).id plan,
      $3::bigint+coalesce(sum(amount) filter(where spend.run_id=$2),0)<=least($4::bigint,
        coalesce((r.plan->'limits'->>'costMicros')::bigint,$4),coalesce((r.budget->>'costMicros')::bigint,$4)) as run_ok,
      $3::bigint+coalesce(sum(amount) filter(where period_start>=period.start),0)<=$5::bigint as period_ok
    from public.rt_runs r cross join period left join spend on true where r.org_id=$1 and r.id=$2 group by r.id,period.start`,
    [
      l.org_id,
      l.id,
      v.upper,
      Math.min(
        v.cap ?? Number.MAX_SAFE_INTEGER,
        p.budgets.defaultRunMicros,
        Number(current.run_limit),
        current.sponsored
          ? Number(current.run_limit)
          : ceiling!.defaultRunMicros,
      ),
      Math.min(
        p.budgets.orgPeriodMicros,
        Number(current.org_limit),
        current.sponsored
          ? Number(current.org_limit)
          : ceiling!.orgPeriodMicros,
      ),
    ],
  );
  if (!room?.run_ok)
    throw new BudgetExhausted("The run has insufficient spending headroom");
  if (!room.period_ok)
    throw new BudgetExhausted(
      "The workspace billing-period budget is exhausted",
    );
  const policy = workCreditPolicy();
  const [a] = await tx.query<Attempt>(
    `insert into public.rt_spend_attempts(org_id,run_id,node_id,operation,ordinal,request_hash,kind,policy_version,
    pricing_version,period_start,plan_id,requested_model,endpoint,tier,upper_micros,credit_policy,reserved_credits,external_action,dispatch_hash,estimated_tool_micros)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) returning *`,
    [
      l.org_id,
      l.id,
      i.node,
      i.operation,
      i.ordinal,
      i.digest,
      v.kind,
      p.version,
      p.config.pricingVersion,
      room.period,
      room.plan,
      v.model ?? null,
      v.endpoint,
      v.tier ?? null,
      v.upper,
      JSON.stringify(policy),
      v.kind === "tool"
        ? policy.definition.toolCredits
        : Math.max(1, tokenCredits(v.tokens, v.model)),
      !!v.write,
      v.dispatchHash ?? i.digest,
      v.estimatedTool ?? null,
    ],
  );
  try {
    await tx.query("select public.rt_credit($1,$2,null)", [l.org_id, a.id]);
  } catch (e) {
    if (e instanceof Error && e.message.includes("USAGE_LIMIT_REACHED"))
      throw new BudgetExhausted(
        "Insufficient available work credits for this reservation",
      );
    throw e;
  }
  return a;
}
async function ledger(tx: Queries, a: Attempt, event: string, o?: Observation) {
  const u = o?.usage ?? unknownUsage();
  const tokens =
    u.input !== null && u.output !== null ? u.input + u.output : null;
  const units =
    event === "dispatch"
      ? null
      : o?.unbilled
        ? 0
        : a.kind === "tool"
          ? a.credit_policy.definition.toolCredits
          : tokens === null
            ? null
            : credits(a.credit_policy, a.requested_model, tokens);
  await tx.query(
    `insert into public.rt_usage_ledger(org_id,run_id,node_id,kind,attempt_id,event_kind,requested_model,model,tier,
    provider,execution_id,external_action,tokens,cached_tokens,input_tokens,output_tokens,cache_write_tokens,reasoning_tokens,
    cost_micros,purchase_fee_micros,cost_provenance,credits,pricing_version,period_start,plan_id)
    select org_id,run_id,node_id,kind,id,$3,requested_model,$4,tier,coalesce($5,endpoint),$6,external_action,
      $7,$8,$9,$10,$11,$12,$13,$14,$15,$16,pricing_version,period_start,plan_id from public.rt_spend_attempts where org_id=$1 and id=$2`,
    [
      a.org_id,
      a.id,
      event,
      o?.model ?? null,
      o?.provider ?? null,
      o?.executionId ?? null,
      tokens,
      u.cacheRead,
      u.input,
      u.output,
      u.cacheWrite,
      u.reasoning,
      o?.cost ?? null,
      o?.fee ?? null,
      o?.provenance ?? "unknown",
      units,
    ],
  );
  if (units !== null)
    await tx.query("select public.rt_credit($1,$2,$3)", [
      a.org_id,
      a.id,
      units,
    ]);
}
// A committed dispatch mark grants exactly one caller permission to perform I/O.
export async function dispatchMark(tx: Queries, a: Attempt) {
  await tx.query(
    "select pg_advisory_xact_lock_shared(hashtextextended($1,617))",
    [a.org_id],
  );
  const [f] = await tx.query<{
    halted: boolean;
    shadow: boolean;
    sponsored: boolean;
  }>(
    "select f.halted,f.shadow,exists(select 1 from public.rt_evaluations e where e.org_id=f.org_id and e.run_id=$2) sponsored from public.rt_rollout f where f.org_id=$1",
    [a.org_id, a.run_id],
  );
  if (f?.halted || (f?.sponsored && !f.shadow)) throw new BudgetExhausted();
  const rows = await tx.query(
    "update public.rt_spend_attempts set state='dispatched' where org_id=$1 and id=$2 and state='reserved' returning id",
    [a.org_id, a.id],
  );
  if (!rows.length) return false;
  await ledger(tx, a, "dispatch");
  return true;
}
export async function observe(
  tx: Queries,
  a: Attempt,
  o: Observation,
  reconcile = false,
) {
  await tx.query("select pg_advisory_xact_lock(hashtextextended($1,7832))", [
    a.org_id,
  ]);
  const [row] = await tx.query<Attempt>(
    "select * from public.rt_spend_attempts where org_id=$1 and id=$2 for update",
    [a.org_id, a.id],
  );
  if (row.state === "reserved" || row.state === "released")
    throw new Error("Attempt was never dispatched");
  if (row.state === "observed" && !reconcile) return;
  const event = reconcile ? "reconciliation" : "observation";
  if (reconcile) {
    const [prior] = await tx.query(
      "select id from public.rt_usage_ledger where org_id=$1 and attempt_id=$2 and event_kind='reconciliation'",
      [a.org_id, a.id],
    );
    if (prior) {
      if (
        row.outcome?.cost !== o.cost ||
        row.outcome?.fee !== o.fee ||
        row.outcome?.usage.input !== o.usage.input ||
        row.outcome?.usage.output !== o.usage.output
      )
        throw new Error("Conflicting reconciliation");
      return;
    }
    if (
      o.cost === null ||
      o.fee === null ||
      (a.kind === "model" &&
        !o.unbilled &&
        (o.usage.input === null || o.usage.output === null))
    )
      throw new Error("Incomplete billing evidence");
  }
  for (const value of [o.cost, o.fee, ...Object.values(o.usage)])
    if (value !== null && (!Number.isSafeInteger(value) || value < 0))
      throw new Error("Invalid usage measurement");
  await ledger(tx, row, event, o);
  const total = o.cost === null || o.fee === null ? null : o.cost + o.fee;
  if (total !== null)
    await tx.query(
      "update public.rt_runs set cost_micros=cost_micros+$3 where org_id=$1 and id=$2",
      [a.org_id, a.run_id, total - Number(row.actual_micros ?? 0)],
    );
  await tx.query(
    `update public.rt_spend_attempts set state='observed',actual_micros=$3,outcome=$4 where org_id=$1 and id=$2`,
    [
      a.org_id,
      a.id,
      o.cost === null || o.fee === null ? null : o.cost + o.fee,
      JSON.stringify(
        reconcile
          ? { ...o, answer: row.outcome?.answer, fault: row.outcome?.fault }
          : o,
      ),
    ],
  );
}
// Billing-only reconciliation needs tenant authority, including after a run's execution lease ends.
export async function reconcileBilling(
  db: Db,
  org: string,
  id: string,
  o: Observation,
) {
  await db.transaction(async (tx) => {
    await tx.query(
      "select r.id from public.rt_runs r join public.rt_spend_attempts a on (r.org_id,r.id)=(a.org_id,a.run_id) where a.org_id=$1 and a.id=$2 for update of r",
      [org, id],
    );
    const [a] = await tx.query<Attempt>(
      "select * from public.rt_spend_attempts where org_id=$1 and id=$2",
      [org, id],
    );
    if (!a) throw new Error("Attempt unavailable");
    await observe(tx, a, o, true);
  });
}
export function fenced<T>(db: Db, l: Lease, work: (tx: Queries) => Promise<T>) {
  return db.transaction(async (tx) => {
    await lockLease(tx, l);
    const result = await work(tx);
    await flushTimings(tx, db, l);
    return result;
  });
}
