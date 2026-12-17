import { span } from "./timing";
import type { resolveAndBindAccountIdentifiers } from "../account-identifier-resolver";
import { PayloadMismatch, validatePayload } from "./output-schema";
import { validateToolArguments } from "../workflows/tool-contract";
import type { Db, Queries } from "./db";
import { disjointReviewedDeliveries } from "./write-conflicts";
import {
  executeEffect,
  hash,
  ToolError,
  type Json,
  type ToolProvider,
} from "./effects";
import type { Transport } from "./gateway/policy";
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
  signal?: AbortSignal;
  inventoryKnown?: boolean;
  routingIndex?(): Promise<
    Pick<CatalogTool, "toolkit" | "tool" | "description">[]
  >;
  catalog?(): Promise<CatalogTool[]>;
  prepareCapabilities?(): Promise<void>;
  checkAction?(
    action: Action,
    args: Record<string, Json>,
    write: boolean,
  ): void;
  needsApproval?(action: Action): boolean;
  provider: ToolProvider;
  authority(org: string): Promise<Authority>;
  resolveIdentifiers: typeof resolveAndBindAccountIdentifiers;
  gateway?: Transport;
}
export class Pause extends Error {
  constructor(
    readonly reason:
      | "approval"
      | "capacity"
      | "timer"
      | "review"
      | "duplicate_write"
      | "uncertain_resource"
      | "uncertain_write",
  ) {
    super(reason);
  }
}
export class AdmissionError extends Error {
  constructor(
    readonly reason:
      "invalid_arguments" | "permission_changed" | "review_too_large",
  ) {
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
  effectIdentity?: string,
) {
  const rows = await tx.query(
    `select a.id from public.rt_approvals a join public.rt_runs r on (r.org_id,r.id)=(a.org_id,a.run_id)
    where a.org_id=$1 and a.run_id=$2 and a.node_id=$3 and a.action_hash=$4 and a.status='approved'
    and a.decided_by=a.requested_for and a.requested_for=r.user_id and a.expires_at>clock_timestamp()
    union all select u.effect_id from public.rt_bound_uses u join public.rt_effects e on (e.org_id,e.id)=(u.org_id,u.effect_id) join public.rt_bound_grants g on (g.org_id,g.version_id,g.node_id)=(u.org_id,u.version_id,u.node_id) where u.org_id=$1 and e.run_id=$2 and u.node_id=$3 and u.action_hash=$4 and (e.id::text=$5 or e.idempotency_key=$5) and g.expires_at>clock_timestamp()`,
    [lease.org_id, lease.id, node, key, effectIdentity ?? null],
  );
  return rows.length > 0;
}
export async function requestApproval(
  db: Db,
  lease: Lease,
  node: string,
  key: string,
  review?: {
    tool: string;
    toolkit: string;
    account: string;
    version: string;
    args: Json;
  },
) {
  return db.transaction(async (tx) => {
    await lockLease(tx, lease);
    if (await currentApproval(tx, lease, node, key)) return true;
    if (review) {
      const [oversized] = await tx.query(
        "select id from public.rt_chat_turns where org_id=$1 and id=$2 and length($3::jsonb::text)>16000",
        [lease.org_id, lease.id, JSON.stringify(review)],
      );
      if (oversized) throw new AdmissionError("review_too_large");
    }
    await tx.query(
      `insert into public.rt_approvals(org_id,run_id,node_id,action_hash,requested_for,expires_at)
      select org_id,id,$3,$4,user_id,clock_timestamp()+interval '30 minutes' from public.rt_runs where org_id=$1 and id=$2
      and user_id is not null and not exists(select 1 from public.rt_approvals a where a.org_id=$1 and a.run_id=$2
      and a.node_id=$3 and action_hash=$4 and status='pending' and expires_at>clock_timestamp())`,
      [lease.org_id, lease.id, node, key],
    );
    if (review)
      await tx.query(
        "update public.rt_approvals set review=$5 where org_id=$1 and run_id=$2 and node_id=$3 and action_hash=$4 and status='pending'",
        [lease.org_id, lease.id, node, key, JSON.stringify(review)],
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
  try {
    validateToolArguments(tool.schema, bound.args);
  } catch {
    throw new AdmissionError("invalid_arguments");
  }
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
  let auth = await services.authority(lease.org_id);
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
          const result = await span(db, lease, "tool", () =>
            timed(timeout, (signal) =>
              services.provider.execute(
                {
                  ...call,
                  signal: services.signal
                    ? AbortSignal.any([signal, services.signal])
                    : signal,
                },
                id,
              ),
            ),
          );
          // Only the local store may mint artifact handles for provider data.
          let schemaWarning: string | undefined;
          let payload = result.summary;
          if (!write) {
            try {
              payload = validatePayload(tool.output_schema, result.summary);
            } catch (error) {
              schemaWarning =
                error instanceof PayloadMismatch
                  ? error.message
                  : "The provider output contract could not be validated.";
            }
          }
          return {
            schemaWarning,
            summary: payload,
            providerRef: result.providerRef,
            costMicros: result.costMicros,
          };
        },
      },
      undefined,
      {
        maxAttempts: node.retry.maxAttempts,
        toolPrice: tool.cost_micros || undefined,
        runCap: Math.min(plan.limits.costMicros, auth.limits.costMicros),
        async refreshAuthority() {
          auth = await services.authority(lease.org_id);
        },
        async beforeSend(tx, effectId) {
          const fresh = catalogTool(await loadCatalog(tx, lease.org_id), a);
          if (
            !fresh ||
            auth.org !== lease.org_id ||
            !granted(auth, a) ||
            !auth.scopes.includes(fresh.scope) ||
            !plan.scopes.includes(fresh.scope) ||
            fresh.cost_micros !== tool.cost_micros ||
            classification(fresh) !== effect ||
            hash(fresh.schema) !== hash(tool.schema)
          )
            throw new AdmissionError("permission_changed");
          if (services.checkAction && write) {
            const duplicate = await tx.query(
              "select id from public.rt_effects where org_id=$1 and run_id=$2 and id<>$3 and toolkit=$4 and tool=$5 and args_hash=$6 and account_id=$7 and status in ('succeeded','unknown','dispatched')",
              [
                lease.org_id,
                lease.id,
                effectId,
                a.toolkit,
                a.tool,
                hash(args),
                a.account,
              ],
            );
            if (duplicate.length) throw new Pause("duplicate_write");
          }
          validateToolArguments(fresh.schema, args);
          services.checkAction?.(a, args, write);
          if (write && !services.needsApproval?.(a)) {
            // The run and effect are fenced. Serialize all consumers of the version grant.
            const [g] = await tx.query<{ version_id: string }>(
              "select g.version_id from public.rt_bound_grants g join public.rt_runs r on (r.org_id,r.workflow_version_id)=(g.org_id,g.version_id) join public.rt_workflows w on (w.org_id,w.current_version)=(g.org_id,g.version_id) where g.org_id=$1 and r.id=$2 and g.node_id=$3 and g.reviewer=r.user_id and w.lifecycle='active' and $4=any(g.allowed) and g.expires_at>clock_timestamp()",
              [lease.org_id, lease.id, node.id, key],
            );
            if (g) {
              await tx.query(
                "select pg_advisory_xact_lock(hashtextextended($1,678))",
                [g.version_id + node.id],
              );
              await tx.query(
                "insert into public.rt_bound_uses(org_id,effect_id,version_id,node_id,action_hash) select g.org_id,$2,g.version_id,g.node_id,$5 from public.rt_bound_grants g where g.org_id=$1 and g.version_id=$3 and g.node_id=$4 and g.expires_at>clock_timestamp() and g.action_limit>(select count(*) from public.rt_bound_uses u where (u.org_id,u.version_id,u.node_id)=(g.org_id,g.version_id,g.node_id)) on conflict do nothing",
                [lease.org_id, effectId, g.version_id, node.id, key],
              );
            }
          }
          if (
            (write || services.needsApproval?.(a)) &&
            !(await currentApproval(tx, lease, node.id, key, effectId))
          )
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
            ambiguous_resource: boolean;
          }>(
            `select
        count(*) filter(where run_id=$2 and status='dispatched')::int run,
        count(*) filter(where toolkit=$3 and status='dispatched')::int kit,
        coalesce(bool_or(status='dispatched' and resource_key=$4 and effect='write' and not(independent and $5)),false) conflict,
        coalesce(bool_or(status='unknown' and resource_key=$4 and effect='write'),false) uncertain,
        coalesce(bool_or(status='unknown' and effect='write' and toolkit=$3 and account_id=$6
          and resource_key is distinct from $4 and (resource_key=$7 or $4=$7 or resource_key is null)),false) ambiguous_resource
        from public.rt_effects where org_id=$1 and status in ('dispatched','unknown')`,
            [
              lease.org_id,
              lease.id,
              a.toolkit,
              resource,
              !!a.independent,
              a.account,
              hash([a.toolkit, a.account, null]),
            ],
          );
          if (write && busy.ambiguous_resource)
            throw new Pause("uncertain_resource");
          if (
            write &&
            busy.uncertain &&
            !(await disjointReviewedDeliveries(
              tx,
              lease,
              node.id,
              fresh,
              a,
              args,
              resource,
              key,
            ))
          )
            throw new Pause("uncertain_resource");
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
        coalesce(sum(cost_micros),0)::text cost from public.rt_usage_ledger where org_id=$1 and run_id=$2 and kind='tool' and event_kind in ('dispatch','legacy')`,
            [lease.org_id, lease.id],
          );
          const [clock] = await tx.query<{
            age: number;
            step_age: number;
            steps: number;
          }>(
            `select
        (extract(epoch from clock_timestamp()-(case when r.conversation_id is null then coalesce(r.plan_started_at,r.created_at) else r.created_at end))*1000)::float8 age,
        (extract(epoch from clock_timestamp()-s.started_at)*1000)::float8 step_age,
        (select count(*)::int from public.rt_steps where org_id=r.org_id and run_id=r.id and kind<>'controller') steps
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
            "update public.rt_effects set resource_key=$3,independent=$4,account_id=$5 where org_id=$1 and id=$2",
            [lease.org_id, effectId, resource, !!a.independent, a.account],
          );
        },
      },
    );
    if (result.status === "dispatched") throw new Pause("capacity");
    if (result.status === "unknown") throw new Pause("uncertain_write");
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
    return write ? validatePayload(tool.output_schema, value) : value;
  } catch (error) {
    if (error instanceof Pause && error.reason === "approval")
      await requestApproval(db, lease, node.id, key, {
        tool: a.tool,
        toolkit: a.toolkit,
        account: a.account,
        version: a.version,
        args,
      });
    throw error;
  }
}
