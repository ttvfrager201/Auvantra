import { validatePayload } from "./output-schema";
import { analyzeEvidence } from "../evidence-analysis";
import { BudgetExhausted } from "./gateway/types";
import { validateToolArguments } from "../workflows/tool-contract";
import type { Db, Queries } from "./db";
import {
  actionHash,
  AdmissionError,
  dispatch,
  Pause,
  prepare,
  requestApproval,
  type Execution,
  type Services,
} from "./dispatch";
import { executeEffect, hash, type Json } from "./effects";
import {
  bind,
  evaluate,
  pathParts,
  predicate,
  readPath,
  type Context,
} from "./language";
import { nodeContext, persistOutput } from "./outputs";
import type { Plan, PlanNode } from "./plan";
import { lockLease, type Lease } from "./store";
import { catalogTool, loadCatalog, validatePlan } from "./validator";
import { chat } from "./gateway/chat";
import { confirmations, verifyCriteria, type Failure } from "./verifier";

interface Step {
  node_id: string;
  status: string;
  waiting_reason: string | null;
  partial: boolean;
  last_polled_attempt: number | null;
  criteria_failures: Failure[];
}
const params = (lease: Lease) => [lease.org_id, lease.id];
async function fenced<T>(
  db: Db,
  lease: Lease,
  work: (tx: Queries) => Promise<T>,
) {
  return db.transaction(async (tx) => {
    await lockLease(tx, lease);
    return work(tx);
  });
}
export async function admitPlan(
  db: Db,
  lease: Lease,
  input: unknown,
  services: Services,
) {
  const auth = await services.authority(lease.org_id);
  if (auth.org !== lease.org_id) throw new Error("Organization mismatch");
  return fenced(db, lease, async (tx) => {
    const result = validatePlan(
      input,
      await loadCatalog(tx, lease.org_id),
      auth,
    );
    if (!result.plan) return result.errors;
    const plan = result.plan,
      digest = hash(plan);
    const [existing] = await tx.query<{ plan_hash: string | null }>(
      "select plan_hash from public.rt_runs where org_id=$1 and id=$2",
      params(lease),
    );
    if (existing.plan_hash) {
      if (existing.plan_hash !== digest)
        throw new Error("Run already has a different plan");
      return [];
    }
    await tx.query(
      `update public.rt_runs set plan=$3,plan_hash=$4,budget=$5,user_id=coalesce(user_id,public.rt_subject(org_id)),plan_started_at=case when conversation_id is null then clock_timestamp() else created_at end
      where org_id=$1 and id=$2`,
      [
        ...params(lease),
        JSON.stringify(plan),
        digest,
        JSON.stringify(auth.limits),
      ],
    );
    for (const n of plan.nodes)
      await tx.query(
        `insert into public.rt_steps(org_id,run_id,node_id,kind,depends_on,criteria)
      values ($1,$2,$3,$4,$5,$6)`,
        [
          ...params(lease),
          n.id,
          n.kind,
          n.dependsOn,
          JSON.stringify(n.successCriteria ?? []),
        ],
      );
    return [];
  });
}
async function stepRows(tx: Queries, lease: Lease) {
  return tx.query<Step>(
    "select node_id,status,waiting_reason,partial,last_polled_attempt,criteria_failures from public.rt_steps where org_id=$1 and run_id=$2",
    params(lease),
  );
}
async function settled(exec: Execution, node: string, outputSchema?: object) {
  const rows = await exec.db.query<{
    item_key: string;
    value: Json;
    effect: string;
  }>(
    `select e.item_key,e.effect,
    case when r.artifact_id is null then r.summary else a.content end as value
    from public.rt_effects e join public.rt_receipts r on (r.org_id,r.effect_id)=(e.org_id,e.id)
    left join public.rt_artifacts a on a.org_id=r.org_id and a.run_id=e.run_id and a.id=r.artifact_id
    where e.org_id=$1 and e.run_id=$2 and e.node_id=$3 and e.status='succeeded'`,
    [...params(exec.lease), node],
  );
  if (outputSchema)
    for (const row of rows)
      if (row.effect === "write")
        row.value = validatePayload(outputSchema, row.value);
  return new Map(rows.map((r) => [r.item_key, r.value]));
}
function assignCursor(args: Record<string, Json>, path: string, cursor: Json) {
  const parts = pathParts(path);
  let target = args;
  for (const p of parts.slice(0, -1)) {
    const child = target[p.key] ?? {};
    if (!child || typeof child !== "object" || Array.isArray(child))
      throw new Error("Invalid cursor input");
    target[p.key] = child;
    target = child;
  }
  target[parts[parts.length - 1].key] = cursor;
}
type Outcome = { value: Json; partial?: boolean } | { more: true };
async function runNode(
  exec: Execution,
  n: PlanNode,
  ctx: Context,
): Promise<Outcome> {
  const { db, lease, services } = exec;
  if (n.kind === "event_input") {
    const [event] = await db.query<{ payload: Record<string, Json> }>(
      `select e.payload from public.rt_trigger_events e join public.rt_runs r on (r.org_id,r.id,r.trigger_id)=(e.org_id,e.run_id,e.trigger_id) where r.org_id=$1 and r.id=$2 and r.kind='event'`,
      params(lease),
    );
    if (!event) throw new Error("Verified event input unavailable");
    validateToolArguments(n.outputSchema, event.payload);
    return { value: event.payload };
  }
  if (n.kind === "call") {
    const saved = await settled(
      exec,
      n.id,
      catalogTool(exec.catalog, n.action)?.output_schema,
    );
    if (saved.has("call")) return { value: saved.get("call")! };
    return { value: await dispatch(exec, n, n.action, ctx, "call") };
  }
  if (n.kind === "paginate") {
    const pages = await settled(
        exec,
        n.id,
        catalogTool(exec.catalog, n.action)?.output_schema,
      ),
      items: Json[] = [],
      seen = new Set<string>();
    let cursor: Json = null;
    for (let i = 0; i < n.maxPages; i++) {
      const k = String(i);
      const page = pages.has(k)
        ? pages.get(k)!
        : await dispatch(exec, n, n.action, ctx, k, (args) => {
            if (i) assignCursor(args, n.cursorInput, cursor);
          });
      const batch = readPath(page, n.collect);
      if (!Array.isArray(batch)) throw new Error("Invalid page collection");
      const next = readPath(page, n.cursorOutput);
      if (
        next !== undefined &&
        next !== null &&
        typeof next !== "string" &&
        typeof next !== "number"
      )
        throw new Error("Invalid next cursor");
      const remaining = n.maxItems - items.length;
      items.push(...batch.slice(0, remaining));
      const more = next !== undefined && next !== null && next !== "";
      const partial =
        batch.length > remaining ||
        (more &&
          (items.length === n.maxItems ||
            i + 1 === n.maxPages ||
            seen.has(hash(next!))));
      if (partial || !more)
        return { value: { items, count: items.length, partial }, partial };
      seen.add(hash(next!));
      cursor = next!;
      if (!pages.has(k)) return { more: true };
    }
    throw new Error("Pagination invariant");
  }
  if (n.kind === "wait") {
    if (n.event) {
      const signal = await db.query(
        "select id from public.rt_events where org_id=$1 and run_id=$2 and type='runtime_signal' and data->>'name'=$3 limit 1",
        [...params(lease), n.event],
      );
      if (!signal.length) throw new Pause("timer");
      return { value: true };
    }
    const [clock] = await db.query<{ due: boolean }>(
      "select clock_timestamp()>=$1::timestamptz as due",
      [n.until],
    );
    if (!clock.due) throw new Pause("timer");
    return { value: true };
  }
  if (n.kind === "approval") {
    const tool = catalogTool(exec.catalog, n.action)!;
    const args = await prepare(
      services,
      lease,
      exec.user,
      n.action,
      ctx,
      tool,
      n.timeoutMs,
    );
    if (
      !(await requestApproval(db, lease, n.target, actionHash(n.action, args), {
        tool: n.action.tool,
        toolkit: n.action.toolkit,
        version: n.action.version,
        account: n.action.account,
        args,
      }))
    )
      throw new Pause("approval");
    return { value: true };
  }
  if (n.kind === "branch")
    return {
      value: bind(predicate(n.condition, ctx) ? n.then : n.otherwise, ctx),
    };
  if (n.kind === "llm") {
    const gateway = services.gateway;
    if (!gateway) throw new Error("Model gateway unavailable");
    const input = bind(n.input, ctx);
    let remaining = n.timeoutMs;
    const result = await executeEffect(
      db,
      lease,
      {
        node: n.id,
        itemKey: "llm",
        mode: "read",
        toolkit: "test_gateway",
        tool: "chat",
        version: "1",
        args: input,
      },
      {
        async execute() {
          const reply = await chat(
            {
              db,
              lease,
              node: n.id,
              transport: gateway,
              signal: AbortSignal.timeout(remaining),
            },
            {
              operation: "llm",
              purpose:
                n.purpose ?? (n.tier === "sonnet" ? "planning" : "extract"),
              risk: exec.plan.risk,
              optional: n.optional,
              messages: [{ role: "user", content: JSON.stringify(input) }],
              schema: n.outputSchema,
            },
          );
          const value: Json = JSON.parse(reply.text);
          validateToolArguments(
            {
              type: "object",
              properties: { value: n.outputSchema },
              required: ["value"],
            },
            { value },
          );
          return { summary: value };
        },
      },
      undefined,
      {
        model: true,
        maxAttempts: 1,
        async beforeSend(tx) {
          const [capacity] = await tx.query<{
            running: number;
            remaining: number;
          }>(
            `select
          (select count(*)::int from public.rt_effects where org_id=$1 and run_id=$2 and status='dispatched') running,
          least($4::bigint-extract(epoch from clock_timestamp()-s.started_at)*1000,
          $5::bigint-extract(epoch from clock_timestamp()-r.plan_started_at)*1000)::float8 remaining
          from public.rt_runs r join public.rt_steps s on r.org_id=s.org_id and r.id=s.run_id
          where r.org_id=$1 and r.id=$2 and s.node_id=$3`,
            [...params(lease), n.id, n.timeoutMs, exec.plan.limits.runtimeMs],
          );
          if (capacity.running >= exec.plan.limits.parallelism)
            throw new Pause("capacity");
          remaining = Math.floor(capacity.remaining);
          if (remaining <= 0) throw new Error("Execution limit exceeded");
        },
      },
    );
    if (result.status === "dispatched") throw new Pause("capacity");
    if (result.status !== "succeeded")
      throw new Error("Model generation incomplete");
    if (result.receipt.artifact_id)
      return { value: (await settled(exec, n.id)).get("llm")! };
    return { value: result.receipt.summary };
  }
  const items = bind(n.collection, ctx);
  if (!Array.isArray(items)) throw new Error("Collection must be an array");
  const local = (item: Json) => ({ ...ctx, item });
  if (n.kind === "map") {
    if (items.length > n.maxItems) throw new Error("Map item limit exceeded");
    const keys = items.map((item) => {
      const key = evaluate(n.identity, local(item));
      if (typeof key !== "string" && typeof key !== "number")
        throw new Error("Invalid item identity");
      return JSON.stringify(key);
    });
    if (new Set(keys).size !== keys.length)
      throw new Error("Duplicate map identity");
    const saved = await settled(
      exec,
      n.id,
      catalogTool(exec.catalog, n.template)?.output_schema,
    );
    const chunk = items
      .map((item, i) => ({ item, key: keys[i] }))
      .filter((x) => !saved.has(x.key))
      .slice(0, Math.min(n.concurrency, exec.plan.limits.parallelism));
    const results = await Promise.allSettled(
      chunk.map(async ({ item, key }) =>
        saved.set(key, await dispatch(exec, n, n.template, local(item), key)),
      ),
    );
    const failure = results.find((r) => r.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    return saved.size === keys.length
      ? { value: { items: keys.map((k) => saved.get(k)!), count: keys.length } }
      : { more: true };
  }
  if (n.kind === "select")
    return { value: items.map((item) => evaluate(n.value, local(item))) };
  if (n.kind === "filter")
    return { value: items.filter((item) => predicate(n.where, local(item))) };
  if (n.kind === "aggregate")
    return {
      value: analyzeEvidence(items, {
        path: "",
        idField: n.idField,
        amountField: n.amountField,
        currencyField: n.currencyField,
      }),
    };
  const groups = new Map<string, { key: Json; items: Json[] }>();
  for (const item of items) {
    const key = evaluate(n.key, local(item)),
      id = hash(key),
      group = groups.get(id);
    if (!group) groups.set(id, { key, items: [item] });
    else if (n.kind === "group") group.items.push(item);
    else if (hash(group.items[0]) !== hash(item))
      throw new Error("Conflicting duplicate identity");
  }
  const values = [...groups.values()];
  return { value: n.kind === "group" ? values : values.map((g) => g.items[0]) };
}
export async function drive(exec: Execution, n: PlanNode) {
  const { db, lease } = exec;
  const started = await fenced(db, lease, async (tx) => {
    const [s] = await tx.query(
      `update public.rt_steps set status='running',waiting_reason=null,last_polled_attempt=$4,
      started_at=case when status='running' then started_at else clock_timestamp() end,
      attempts=attempts+case when status='running' then 0 else 1 end
      where org_id=$1 and run_id=$2 and node_id=$3 and status in ('pending','blocked','running') returning id`,
      [...params(lease), n.id, lease.attempt],
    );
    return !!s;
  });
  if (!started) return;
  try {
    const [clock] = await db.query<{ expired: boolean }>(
      "select clock_timestamp()>started_at+$4::int*interval '1 millisecond' as expired from public.rt_steps where org_id=$1 and run_id=$2 and node_id=$3",
      [...params(lease), n.id, n.timeoutMs],
    );
    if (clock.expired) throw new Error("Node timeout exceeded");
    const ctx = await nodeContext(db, lease, n);
    const result = await runNode(exec, n, ctx);
    if ("more" in result) return;
    const confirmed = await confirmations(
      db,
      lease,
      n.successCriteria ?? [],
      n.id + ".successCriteria",
      n.timeoutMs,
      exec.services.gateway,
    );
    await fenced(db, lease, async (tx) => {
      await persistOutput(tx, lease, n.id, result.value, result.partial);
      const failures = await verifyCriteria(
        tx,
        lease,
        n.successCriteria ?? [],
        n.id + ".successCriteria",
        confirmed,
      );
      await lockLease(tx, lease);
      const [elapsed] = await tx.query<{ expired: boolean }>(
        "select clock_timestamp()>started_at+$4::int*interval '1 millisecond' as expired from public.rt_steps where org_id=$1 and run_id=$2 and node_id=$3",
        [...params(lease), n.id, n.timeoutMs],
      );
      if (elapsed.expired)
        failures.push({
          criterion: n.id + ".timeoutMs",
          reason: "Node timeout exceeded",
        });
      await tx.query(
        `update public.rt_steps set status=$4,criteria_failures=$5,finished_at=clock_timestamp()
        where org_id=$1 and run_id=$2 and node_id=$3`,
        [
          ...params(lease),
          n.id,
          failures.length ? "failed" : "succeeded",
          JSON.stringify(failures),
        ],
      );
    });
  } catch (e) {
    // If the provider dropped the lease (including auth_expired), this lock
    // fails and no stale worker result or diagnostic is written.
    await fenced(db, lease, async (tx) => {
      if (e instanceof Pause && e.reason === "capacity") return;
      const reason =
        e instanceof Pause || e instanceof AdmissionError
          ? e.reason
          : e instanceof BudgetExhausted
            ? "Insufficient runtime budget"
            : e instanceof Error &&
                [
                  "Insufficient runtime budget",
                  "Execution limit exceeded",
                  "Node timeout exceeded",
                  "Effect attempt limit reached",
                  "Map item limit exceeded",
                  "Duplicate map identity",
                ].includes(e.message)
              ? e.message
              : "Node execution failed";
      await tx.query(
        "update public.rt_steps set status=$4,waiting_reason=$5 where org_id=$1 and run_id=$2 and node_id=$3",
        [
          ...params(lease),
          n.id,
          e instanceof Pause ? "blocked" : "failed",
          reason,
        ],
      );
    });
  }
}
async function finish(
  tx: Queries,
  lease: Lease,
  plan: Plan,
  status: string,
  failures: Failure[],
) {
  await lockLease(tx, lease);
  const report = { planHash: hash(plan), status, failures };
  await tx.query(
    "update public.rt_runs set verification=$3,status=$4,lease_owner=null,lease_until=null where org_id=$1 and id=$2",
    [...params(lease), JSON.stringify(report), status],
  );
  return status;
}
export async function tick(
  db: Db,
  lease: Lease,
  services: Services,
): Promise<string> {
  const state = await fenced(db, lease, async (tx) => {
    const [r] = await tx.query<{ plan: Plan; user_id: string; age: number }>(
      `select plan,user_id,
      (extract(epoch from clock_timestamp()-plan_started_at)*1000)::float8 age from public.rt_runs where org_id=$1 and id=$2`,
      params(lease),
    );
    if (!r.plan) throw new Error("Plan has not been admitted");
    return {
      ...r,
      catalog: await loadCatalog(tx, lease.org_id),
      steps: await stepRows(tx, lease),
    };
  });
  const { plan, catalog } = state,
    auth = await services.authority(lease.org_id);
  const validation = validatePlan(plan, catalog, auth);
  if (
    auth.org !== lease.org_id ||
    validation.errors.length ||
    state.age >= plan.limits.runtimeMs
  ) {
    return fenced(db, lease, (tx) =>
      finish(tx, lease, plan, "blocked", [
        {
          criterion: "admission",
          reason:
            validation.errors[0]?.message ??
            "Execution authority or runtime limit",
        },
      ]),
    );
  }
  const lookup = new Map(state.steps.map((s) => [s.node_id, s]));
  function runnable(s: Step | undefined) {
    return (
      s?.status === "pending" ||
      s?.status === "running" ||
      (s?.status === "blocked" && s.last_polled_attempt !== lease.attempt)
    );
  }
  const ready = plan.nodes.filter(
    (n) =>
      runnable(lookup.get(n.id)) &&
      n.dependsOn.every((d) => lookup.get(d)?.status === "succeeded"),
  );
  // Prefer untouched independent work over nodes already waiting on a person.
  ready.sort(
    (a, b) =>
      Number(lookup.get(a.id)?.status === "blocked") -
      Number(lookup.get(b.id)?.status === "blocked"),
  );
  const exec: Execution = {
    db,
    lease,
    services,
    catalog,
    plan,
    user: state.user_id,
  };
  const outcomes = await Promise.allSettled(
    ready.slice(0, plan.limits.parallelism).map((n) => drive(exec, n)),
  );
  if (outcomes.some((x) => x.status === "rejected")) {
    const [run] = await db.query(
      "select status from public.rt_runs where org_id=$1 and id=$2",
      params(lease),
    );
    if (run?.status === "waiting_reconnection") return "waiting_reconnection";
    throw outcomes.find((x) => x.status === "rejected")!.reason;
  }
  function hasReady(steps: Step[]) {
    const byId = new Map(steps.map((s) => [s.node_id, s]));
    return steps.some(
      (s) =>
        runnable(s) &&
        plan.nodes
          .find((n) => n.id === s.node_id)!
          .dependsOn.every((d) => byId.get(d)?.status === "succeeded"),
    );
  }
  if (hasReady(await stepRows(db, lease))) return "running";
  const confirmed = await confirmations(
    db,
    lease,
    plan.criteria,
    "criteria",
    plan.limits.runtimeMs,
    services.gateway,
  );
  return fenced(db, lease, async (tx) => {
    const steps = await stepRows(tx, lease);
    if (hasReady(steps)) return "running";
    const failures = await verifyCriteria(
      tx,
      lease,
      plan.criteria,
      "criteria",
      confirmed,
    );
    const [runtime] = await tx.query<{ expired: boolean }>(
      "select clock_timestamp()>plan_started_at+$3::bigint*interval '1 millisecond' as expired from public.rt_runs where org_id=$1 and id=$2",
      [...params(lease), plan.limits.runtimeMs],
    );
    if (runtime.expired)
      failures.push({
        criterion: "limits.runtimeMs",
        reason: "Runtime limit exceeded",
      });
    for (const s of steps) {
      if (s.criteria_failures.length) {
        failures.push(...s.criteria_failures);
        continue;
      }
      if (s.status !== "succeeded" || s.partial)
        failures.push({
          criterion: s.node_id,
          reason: s.partial
            ? "Pagination capped"
            : (s.waiting_reason ?? "Dependency incomplete"),
        });
    }
    if (steps.some((s) => s.waiting_reason === "timer"))
      return finish(tx, lease, plan, "queued", failures);
    const incomplete = steps.some((s) => s.status === "blocked");
    return finish(
      tx,
      lease,
      plan,
      incomplete ? "blocked" : failures.length ? "partial" : "completed",
      failures,
    );
  });
}
