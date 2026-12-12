import type { resolveAndBindAccountIdentifiers } from "../account-identifier-resolver";
import { validateToolArguments } from "../workflows/tool-contract";
import type { Db, Queries } from "./db";
import {
  executeEffect,
  hash,
  ToolError,
  type Json,
  type ToolProvider,
} from "./effects";
import type { FakeOnlyGateway } from "./gateway";
import { bind, type Context } from "./language";
import type { Action, Plan, PlanNode } from "./plan";
import { lockLease, type Lease } from "./store";
import {
  catalogTool,
  classification,
  granted,
  loadCatalog,
  type Authority,
  type CatalogTool,
} from "./validator";

export interface Services {
  provider: ToolProvider;
  authority(org: string): Promise<Authority>;
  resolveIdentifiers: typeof resolveAndBindAccountIdentifiers;
  gateway?: FakeOnlyGateway;
}
export class Pause extends Error {
  constructor(readonly reason: "approval" | "capacity" | "timer" | "review") {
    super(reason);
  }
}
export const actionHash = (a: Action, args: Json) =>
  hash([a.toolkit, a.tool, a.version, a.account, args]);
export async function currentApproval(
  tx: Queries,
  lease: Lease,
  node: string,
  key: string,
) {
  const rows = await tx.query(
    `select a.id from public.rt_approvals a join public.rt_runs r on (r.org_id,r.id)=(a.org_id,a.run_id)
    where a.org_id=$1 and a.run_id=$2 and a.node_id=$3 and a.action_hash=$4 and a.status='approved'
    and a.decided_by=a.requested_for and a.requested_for=r.user_id and a.expires_at>clock_timestamp()`,
    [lease.org_id, lease.id, node, key],
  );
  return rows.length > 0;
}
export async function requestApproval(
  db: Db,
  lease: Lease,
  node: string,
  key: string,
) {
  return db.transaction(async (tx) => {
    await lockLease(tx, lease);
    if (await currentApproval(tx, lease, node, key)) return true;
    await tx.query(
      `insert into public.rt_approvals(org_id,run_id,node_id,action_hash,requested_for,expires_at)
      select org_id,id,$3,$4,user_id,clock_timestamp()+interval '30 minutes' from public.rt_runs where org_id=$1 and id=$2
      and user_id is not null and not exists(select 1 from public.rt_approvals a where a.org_id=$1 and a.run_id=$2
      and a.node_id=$3 and action_hash=$4 and status='pending' and expires_at>clock_timestamp())`,
      [lease.org_id, lease.id, node, key],
    );
    return false;
  });
}
// This control-plane command accepts a decision only for the session's member
// and exact reviewed hash. A running executor never changes approval decisions.
export async function approveAction(
  db: Db,
  org: string,
  run: string,
  id: string,
  reviewedHash: string,
) {
  return db.transaction(async (tx) => {
    const [r] = await tx.query(
      "select status from public.rt_runs where org_id=$1 and id=$2 for update",
      [org, run],
    );
    if (!r || !["blocked", "queued"].includes(String(r.status))) return false;
    const rows = await tx.query(
      `update public.rt_approvals set status='approved',decided_by=requested_for where org_id=$1 and run_id=$2
      and id=$3 and action_hash=$4 and requested_for=public.rt_subject($1) and status='pending' and expires_at>clock_timestamp() returning id`,
      [org, run, id, reviewedHash],
    );
    if (rows.length)
      await tx.query(
        "update public.rt_runs set status='queued' where org_id=$1 and id=$2 and status='blocked'",
        [org, run],
      );
    return rows.length > 0;
  });
}
export async function timed<T>(
  ms: number,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (ms <= 0) throw new ToolError("timeout", true);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new ToolError("timeout"));
        }, ms);
      }),
      fn(controller.signal),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function prepare(
  services: Services,
  lease: Lease,
  user: string,
  a: Action,
  ctx: Context,
  tool: CatalogTool,
  timeoutMs: number,
  override?: (args: Record<string, Json>) => void,
) {
  const args = structuredClone(bind(a.args, ctx)) as Record<string, Json>;
  override?.(args);
  const bound = await timed(timeoutMs, (signal) =>
    services.resolveIdentifiers({
      toolkit: a.toolkit,
      toolSlug: a.tool,
      accountId: a.account,
      viewer: { id: user, orgId: lease.org_id },
      toolInputParameters: tool.schema,
      args,
      signal,
    }),
  );
  validateToolArguments(tool.schema, bound.args);
  return bound.args as Record<string, Json>;
}
export interface Execution {
  db: Db;
  lease: Lease;
  plan: Plan;
  catalog: CatalogTool[];
  services: Services;
  user: string;
}

export async function dispatch(
  exec: Execution,
  node: PlanNode,
  a: Action,
  ctx: Context,
  itemKey: string,
  override?: (args: Record<string, Json>) => void,
): Promise<Json> {
  const { db, lease, services, plan } = exec;
  const tool = catalogTool(exec.catalog, a);
  if (!tool) throw new Error("Catalog tool unavailable");
  const effect = classification(tool),
    write = effect !== "READ";
  if (effect !== node.effect) throw new Error("Effect class changed");
  const args = await prepare(
    services,
    lease,
    exec.user,
    a,
    ctx,
    tool,
    node.timeoutMs,
    override,
  );
  const key = actionHash(a, args);
  const resource = hash([
    a.toolkit,
    a.account,
    a.resourceKey === undefined ? null : bind(a.resourceKey, ctx),
  ]);
  let timeout = node.timeoutMs;
  try {
    const result = await executeEffect(
      db,
      lease,
      {
        toolkit: a.toolkit,
        tool: a.tool,
        version: a.version,
        account: a.account,
        args,
        mode: write ? "write" : "read",
        node: node.id,
        itemKey,
      },
      {
        async execute(call, id) {
          const result = await timed(timeout, (signal) =>
            services.provider.execute({ ...call, signal }, id),
          );
          // Only the local store may mint artifact handles for provider data.
          return { summary: result.summary, providerRef: result.providerRef };
        },
      },
      undefined,
      {
        maxAttempts: node.retry.maxAttempts,
        async beforeSend(tx, effectId) {
          const auth = await services.authority(lease.org_id);
          const fresh = catalogTool(await loadCatalog(tx, lease.org_id), a);
          if (
            !fresh ||
            auth.org !== lease.org_id ||
            !granted(auth, a) ||
            !auth.scopes.includes(fresh.scope) ||
            !plan.scopes.includes(fresh.scope) ||
            classification(fresh) !== effect ||
            hash(fresh.schema) !== hash(tool.schema)
          )
            throw new Error("Dispatch permission or contract changed");
          validateToolArguments(fresh.schema, args);
          if (write && !(await currentApproval(tx, lease, node.id, key)))
            throw new Pause("approval");
          // Serialize reservation, not provider I/O. The durable dispatched row is
          // the capacity reservation; recovery releases it when the lease expires.
          await tx.query(
            "select pg_advisory_xact_lock(hashtextextended($1,9321))",
            [lease.org_id + "/" + a.toolkit],
          );
          const [busy] = await tx.query<{
            run: number;
            kit: number;
            conflict: boolean;
            uncertain: boolean;
          }>(
            `select
        count(*) filter(where run_id=$2 and status='dispatched')::int run,
        count(*) filter(where toolkit=$3 and status='dispatched')::int kit,
        coalesce(bool_or(status='dispatched' and resource_key=$4 and effect='write' and not(independent and $5)),false) conflict,
        coalesce(bool_or(status='unknown' and resource_key=$4 and effect='write' and not(independent and $5)),false) uncertain
        from public.rt_effects where org_id=$1 and status in ('dispatched','unknown')`,
            [lease.org_id, lease.id, a.toolkit, resource, !!a.independent],
          );
          if (write && busy.uncertain) throw new Pause("review");
          if (
            busy.run >=
              Math.min(auth.limits.parallelism, plan.limits.parallelism) ||
            busy.kit >= fresh.concurrency ||
            (write && busy.conflict)
          )
            throw new Pause("capacity");
          const [used] = await tx.query<{
            calls: number;
            writes: number;
            cost: string;
          }>(
            `select count(*)::int calls,count(*) filter(where external_action)::int writes,
        coalesce(sum(cost_micros),0)::text cost from public.rt_usage_ledger where org_id=$1 and run_id=$2 and kind='tool'`,
            [lease.org_id, lease.id],
          );
          const [clock] = await tx.query<{
            age: number;
            step_age: number;
            steps: number;
          }>(
            `select
        (extract(epoch from clock_timestamp()-r.plan_started_at)*1000)::float8 age,
        (extract(epoch from clock_timestamp()-s.started_at)*1000)::float8 step_age,
        (select count(*)::int from public.rt_steps where org_id=r.org_id and run_id=r.id) steps
        from public.rt_runs r join public.rt_steps s on s.org_id=r.org_id and s.run_id=r.id
        where r.org_id=$1 and r.id=$2 and s.node_id=$3`,
            [lease.org_id, lease.id, node.id],
          );
          const limit = (k: keyof Plan["limits"]) =>
            Math.min(auth.limits[k], plan.limits[k]);
          timeout = Math.floor(
            Math.min(
              node.timeoutMs - clock.step_age,
              limit("runtimeMs") - clock.age,
            ),
          );
          if (
            timeout <= 0 ||
            clock.steps > limit("steps") ||
            used.calls + 1 > limit("toolCalls") ||
            used.writes + Number(write) > limit("externalActions") ||
            Number(used.cost) + fresh.cost_micros > limit("costMicros")
          )
            throw new Error("Execution limit exceeded");
          await lockLease(tx, lease);
          await tx.query(
            "update public.rt_effects set resource_key=$3,independent=$4 where org_id=$1 and id=$2",
            [lease.org_id, effectId, resource, !!a.independent],
          );
          await tx.query(
            `insert into public.rt_usage_ledger(org_id,run_id,node_id,kind,external_action,cost_micros,credits)
        values ($1,$2,$3,'tool',$4,$5,0)`,
            [lease.org_id, lease.id, node.id, write, fresh.cost_micros],
          );
          await tx.query(
            "update public.rt_runs set cost_micros=cost_micros+$3 where org_id=$1 and id=$2",
            [lease.org_id, lease.id, fresh.cost_micros],
          );
        },
      },
    );
    if (result.status === "dispatched") throw new Pause("capacity");
    if (result.status === "unknown") throw new Pause("review");
    if (result.status !== "succeeded")
      throw new Error("Effect " + result.status);
    let value = result.receipt.summary;
    if (result.receipt.artifact_id) {
      const [artifact] = await db.query<{ content: Json }>(
        "select content from public.rt_artifacts where org_id=$1 and run_id=$2 and id=$3",
        [lease.org_id, lease.id, result.receipt.artifact_id],
      );
      if (!artifact) throw new Error("Receipt artifact unavailable");
      value = artifact.content;
    }
    validateToolArguments(
      {
        type: "object",
        properties: { value: tool.output_schema },
        required: ["value"],
      },
      { value },
    );
    return value;
  } catch (error) {
    if (error instanceof Pause && error.reason === "approval")
      await requestApproval(db, lease, node.id, key);
    throw error;
  }
}
