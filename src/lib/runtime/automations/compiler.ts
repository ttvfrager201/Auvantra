import { validateToolArguments } from "../../workflows/tool-contract";
import { requiresSensitiveConfirmation } from "../../tool-risk";
import { actionHash } from "../dispatch";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { afterOccurrence } from "../ownership";
import { scheduleSchema, nextSchedule } from "../../workflows/schema";
import { deterministicIntent, enforcePolicy } from "../../intent-policy";
import { cleanData } from "../alex/context";
import { hash, type Json } from "../effects";
import type { Queries, Db } from "../db";
import { type Plan, LimitsSchema } from "../plan";
import {
  actionOf,
  catalogTool,
  classification,
  loadCatalog,
  validatePlan,
  type Authority,
  type CatalogTool,
} from "../validator";
import { type Lease, lockLease } from "../store";
export const triggerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("manual") }),
  z.strictObject({ kind: z.literal("schedule"), schedule: scheduleSchema }),
  z.strictObject({
    kind: z.literal("event"),
    account: z.string().min(1),
    eventType: z.string().min(1).max(150),
    config: z.record(z.string(), z.json()).optional(),
  }),
]);
export type Trigger = z.infer<typeof triggerSchema>;
export interface Owner {
  org: string;
  user: string;
  agent: string;
}
export interface Spec {
  name: string;
  plan: Plan;
  trigger: Trigger;
  contracts: Record<string, string>;
  estimatedMicros: number | null;
  legacy?: Json;
}
export async function settings(db: Queries, org: string, draining = false) {
  const [row] = await db.query<{ limits: unknown }>(
    "select limits from public.rt_automation_flags where org_id=$1 and enabled and ($2 or not exists(select 1 from public.rt_rollout where org_id=$1 and (halted or not automations)))",
    [org, draining],
  );
  return row ? LimitsSchema.parse(row.limits) : null;
}
export function contractDigest(
  a: NonNullable<ReturnType<typeof actionOf>>,
  t: CatalogTool,
) {
  return hash([
    a.toolkit,
    a.tool,
    a.account,
    a.version,
    t.schema,
    t.originalOutputSchema ?? t.output_schema,
    classification(t),
    t.scope,
  ]);
}
export function compile(
  name: string,
  input: Plan,
  trigger: Trigger,
  catalog: CatalogTool[],
  auth: Authority,
  legacy?: Json,
): Spec {
  const validated = validatePlan(input, catalog, auth);
  if (!validated.plan)
    throw new Error(
      "Invalid workflow: " +
        validated.errors.map((e) => e.path + " " + e.rule).join(", "),
    );
  const plan = validated.plan,
    intent = deterministicIntent(plan.objective);
  if (intent) enforcePolicy(intent);
  if (legacy && hash(cleanData(legacy)) !== hash(legacy))
    throw new Error("Sensitive legacy configuration");
  if (!name.trim() || name.length > 120 || hash(cleanData(plan)) !== hash(plan))
    throw new Error("Invalid workflow content");
  const config = triggerSchema.parse(trigger);
  if (
    config.kind === "event" &&
    !auth.grants.some((g) => g.account === config.account)
  )
    throw new Error("Unbound event account");
  if (hash(cleanData(config)) !== hash(config))
    throw new Error("Sensitive trigger configuration");
  const contracts: Record<string, string> = {};
  let estimatedMicros: number | null = 0;
  for (const n of plan.nodes) {
    if (
      n.successCriteria?.some((c) => "llm_judge" in c) ||
      plan.criteria.some((c) => "llm_judge" in c)
    )
      throw new Error(
        "Compiled workflows require deterministic receipt criteria",
      );
    if (n.kind === "event_input" && config.kind !== "event")
      throw new Error("Event input requires an event trigger");
    if (n.kind === "llm") estimatedMicros = null;
    const a = actionOf(n);
    if (!a) continue;
    if (a.independent || a.resourceKey !== undefined)
      throw new Error("Compiled writes use runtime resource serialization");
    const t = catalogTool(catalog, a)!;
    contracts[n.id] = contractDigest(a, t);
    if (n.kind !== "approval") {
      if (!plan.criteria.some((c) => "receipt" in c && c.receipt === n.id))
        throw new Error("Missing receipt criterion for " + n.id);
      if (!t.cost_micros) estimatedMicros = null;
      if (estimatedMicros !== null)
        estimatedMicros +=
          t.cost_micros *
          n.retry.maxAttempts *
          (n.kind === "map"
            ? n.maxItems
            : n.kind === "paginate"
              ? n.maxPages
              : 1);
    }
  }
  return {
    name,
    plan,
    trigger: config,
    contracts,
    estimatedMicros,
    ...(legacy === undefined ? {} : { legacy }),
  };
}
export interface Version {
  source_key?: string;
  created_at?: Date | number;
  id: string;
  workflow_id: string;
  version: number;
  spec: Spec;
  spec_hash: string;
  agent_id: string;
  lifecycle: string;
  current_version: string;
  pending_version: string | null;
}
export async function version(
  tx: Queries,
  o: Pick<Owner, "org" | "user">,
  id: string,
  lock = false,
) {
  const [v] = await tx.query<Version>(
    `select v.*,w.source_key,w.lifecycle,w.agent_id,w.current_version,w.pending_version from public.rt_workflow_versions v join public.rt_workflows w on (w.org_id,w.id)=(v.org_id,v.workflow_id) where v.org_id=$1 and w.owner_id=$2 and w.owner_id=public.rt_subject($1) and v.id=$3 ` +
      (lock ? "for update of w" : ""),
    [o.org, o.user, id],
  );
  if (!v) throw new Error("Workflow version unavailable");
  return v;
}
export async function save(
  tx: Queries,
  o: Owner,
  spec: Spec,
  opts: {
    workflow?: string;
    base?: string;
    source?: string;
    lease?: Lease;
    imported?: boolean;
  } = {},
) {
  if (opts.lease) await lockLease(tx, opts.lease);
  if (!opts.imported && !(await settings(tx, o.org)))
    throw new Error("Automations disabled");
  const digest = hash(spec as unknown as Json);
  let workflow = opts.workflow ?? randomUUID();
  if (!opts.workflow) {
    const [row] = await tx.query<{ id: string }>(
      `insert into public.rt_workflows(id,org_id,owner_id,agent_id,name,source_key)
   select $1,$2,$3,$4,$5,$6 where public.rt_subject($2)=$3 on conflict(org_id,owner_id,source_key) do nothing returning id`,
      [workflow, o.org, o.user, o.agent, spec.name, opts.source ?? null],
    );
    if (!row) {
      const [prior] = await tx.query<{ id: string }>(
        "select id from public.rt_workflows where org_id=$1 and owner_id=public.rt_subject($1) and owner_id=$2 and source_key=$3",
        [o.org, o.user, opts.source],
      );
      if (!prior) throw new Error("Workflow unavailable");
      workflow = prior.id;
    }
  }
  const [w] = await tx.query<{
    current_version: string;
    pending_version: string | null;
    lifecycle: string;
    agent_id: string;
  }>(
    "select current_version,pending_version,lifecycle,agent_id from public.rt_workflows where org_id=$1 and owner_id=$2 and owner_id=public.rt_subject($1) and id=$3 for update",
    [o.org, o.user, workflow],
  );
  if (!w || w.agent_id !== o.agent || w.lifecycle === "archived")
    throw new Error("Workflow unavailable");
  let ordinal = 1;
  if (w.current_version) {
    const old = await version(tx, o, w.pending_version ?? w.current_version);
    if (old.spec_hash === digest) return old;
    if (opts.base !== old.id)
      throw new Error("Version changed; review the current definition");

    ordinal = old.version + 1;
  }
  const [v] = await tx.query<{ id: string }>(
    `insert into public.rt_workflow_versions(org_id,workflow_id,version,spec,spec_hash,source_prompt,scopes,limits,estimated_cost_micros)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [
      o.org,
      workflow,
      ordinal,
      JSON.stringify(spec),
      digest,
      spec.plan.objective,
      JSON.stringify(spec.plan.scopes),
      JSON.stringify(spec.plan.limits),
      spec.estimatedMicros,
    ],
  );
  await tx.query(
    "update public.rt_workflows set current_version=case when lifecycle='active' then current_version else $3 end,pending_version=case when lifecycle='active' then $3 else null end,lifecycle=case when lifecycle='active' then lifecycle else 'draft' end,name=$4 where org_id=$1 and id=$2",
    [o.org, workflow, v.id, spec.name],
  );
  if (spec.trigger.kind !== "manual")
    await tx.query(
      "insert into public.rt_triggers(org_id,workflow_version_id,kind,config,timezone) values($1,$2,$3,$4,$5)",
      [
        o.org,
        v.id,
        spec.trigger.kind,
        JSON.stringify(spec.trigger),
        spec.trigger.kind === "schedule"
          ? spec.trigger.schedule.timezone
          : null,
      ],
    );
  return version(tx, o, v.id);
}
export async function activate(
  db: Db,
  o: Owner,
  id: string,
  reviewedHash: string,
  now = Date.now(),
) {
  return db.transaction(async (tx) => {
    const v = await version(tx, o, id, true);
    if (
      !(await settings(tx, o.org)) ||
      (v.pending_version ?? v.current_version) !== id ||
      v.lifecycle === "archived" ||
      v.spec_hash !== reviewedHash ||
      hash(v.spec as unknown as Json) !== reviewedHash
    )
      throw new Error("Review the current version");
    if (v.lifecycle === "active" && v.current_version === id) return;
    if (v.lifecycle === "active")
      await tx.query("select public.rt_automation_capacity($1,$2,false)", [
        o.org,
        v.workflow_id,
      ]);
    await tx.query(
      "update public.rt_workflows set current_version=$3,pending_version=null where org_id=$1 and id=$2",
      [o.org, v.workflow_id, id],
    );
    if (v.spec.trigger.kind === "event" && v.current_version !== id) {
      const [prior] = await tx.query<{
        id: string;
        composio_trigger_id: string;
      }>(
        "select t.id,t.composio_trigger_id from public.rt_triggers t join public.rt_workflow_versions v on (v.org_id,v.id)=(t.org_id,t.workflow_version_id) where t.org_id=$1 and v.workflow_id=$2 and t.config=$3::jsonb and t.composio_trigger_id is not null and t.composio_trigger_id not like 'pending:%' for update of t",
        [o.org, v.workflow_id, JSON.stringify(v.spec.trigger)],
      );
      if (prior) {
        await tx.query(
          "update public.rt_triggers set composio_trigger_id=null where org_id=$1 and id=$2",
          [o.org, prior.id],
        );
        await tx.query(
          "update public.rt_triggers set composio_trigger_id=$3 where org_id=$1 and workflow_version_id=$2",
          [o.org, id, prior.composio_trigger_id],
        );
      }
    }
    if (
      v.spec.trigger.kind === "event" &&
      !(
        await tx.query(
          "select id from public.rt_triggers where org_id=$1 and workflow_version_id=$2 and composio_trigger_id is not null and composio_trigger_id not like 'pending:%'",
          [o.org, id],
        )
      ).length
    )
      throw new Error("Register the reviewed event source");
    await tx.query("select public.rt_automation_capacity($1,$2,true)", [
      o.org,
      v.workflow_id,
    ]);
    await tx.query(
      "insert into public.rt_workflow_reviews(org_id,version_id,reviewer,spec_hash) values($1,$2,$3,$4) on conflict do nothing",
      [o.org, id, o.user, reviewedHash],
    );
    await tx.query(
      "update public.rt_workflows set lifecycle='active' where org_id=$1 and id=$2",
      [o.org, v.workflow_id],
    );
    if (v.spec.trigger.kind === "schedule") {
      const schedule = v.spec.trigger.schedule;
      let next = nextSchedule(schedule, now);
      if (v.source_key?.startsWith("import/") && schedule.kind === "interval") {
        const [source] = await tx.query<{ anchor: string | number | null }>(
          `select i.details->'data'->'next_at' anchor from public.rt_automation_imports m join public.rt_automation_imports i on i.org_id=m.org_id and i.owner_id=m.owner_id and m.source='version/'||i.source and m.source_key=i.source_key where m.org_id=$1 and m.owner_id=$2 and m.details->>'version'=$3`,
          [o.org, o.user, id],
        );
        if (source) {
          const anchor =
            typeof source.anchor === "number"
              ? source.anchor
              : Date.parse(source.anchor ?? "");
          if (!Number.isFinite(anchor))
            throw new Error("Review the imported interval schedule anchor");
          next =
            anchor >= now ? anchor : afterOccurrence(schedule, anchor, now);
        }
      }
      await tx.query(
        "update public.rt_triggers set next_fire_at=$3 where org_id=$1 and workflow_version_id=$2",
        [o.org, id, new Date(next)],
      );
    }
  });
}
export async function suspend(
  db: Db,
  o: Owner,
  id: string,
  state: "paused" | "archived",
) {
  return db.transaction(async (tx) => {
    const v = await version(tx, o, id, true);
    if (v.current_version !== id || v.lifecycle === "archived")
      throw new Error("Version changed");
    await tx.query("select public.rt_automation_capacity($1,$2,false)", [
      o.org,
      v.workflow_id,
    ]);
    await tx.query(
      "update public.rt_workflows set lifecycle=$3 where org_id=$1 and id=$2",
      [o.org, v.workflow_id, state],
    );
  });
}
export const recurringReviewSchema = z.object({
  node: z.string(),
  actionHash: z.string().length(64).optional(),
  constraints: z
    .strictObject({
      destinations: z.record(z.string(), z.string().min(1)),
      operations: z.array(z.record(z.string(), z.json())).min(1).max(32),
      limit: z.number().int().min(1).max(100),
    })
    .optional(),
  expiresAt: z.iso.datetime(),
});
function containsBinding(value: Json): boolean {
  if (value === null || typeof value !== "object") return false;
  return (
    Object.keys(value).some((k) => k === "$ref" || k === "$tpl") ||
    Object.values(value).some(containsBinding)
  );
}
export function authorizeRecurring(
  db: Db,
  o: Owner,
  id: string,
  digest: string,
  input: z.infer<typeof recurringReviewSchema>,
) {
  return db.transaction(async (tx) => {
    const v = await version(tx, o, id, true),
      n = v.spec.plan.nodes.find((n) => n.id === input.node),
      until = Date.parse(input.expiresAt);
    if (
      !(await settings(tx, o.org)) ||
      v.lifecycle !== "active" ||
      v.current_version !== id ||
      v.spec_hash !== digest ||
      !(n?.kind === "call" || (input.constraints && n?.kind === "map")) ||
      n.effect !== "WRITE" ||
      v.spec.legacy ||
      requiresSensitiveConfirmation(
        (n.kind === "map" ? n.template : n.action).tool,
      ) ||
      v.spec.plan.nodes.some((p) => p.kind === "approval")
    )
      throw new Error("Review this action on each run");
    if (
      !Number.isFinite(until) ||
      until <= Date.now() ||
      until > Date.now() + 30 * 86400000
    )
      throw new Error("Recurring approval must expire within 30 days");
    const a = n.kind === "map" ? n.template : n.action;
    if (input.constraints) {
      const c = input.constraints,
        fields = Object.entries(c.destinations);
      if (input.actionHash || !fields.length)
        throw new Error(
          "Explicit destinations and concrete operations required",
        );
      const t = catalogTool(await loadCatalog(tx, o.org), a);
      if (!t || classification(t) !== "WRITE")
        throw new Error("Unverified tool");
      const hashes = c.operations.map((args) => {
        if (
          containsBinding(args) ||
          hash(args) !== hash(cleanData(args)) ||
          fields.some(([k, v]) => !Object.hasOwn(args, k) || args[k] !== v)
        )
          throw new Error("Operation outside reviewed destination");
        validateToolArguments(t.schema, args);
        return actionHash(a, args);
      });
      await tx.query(
        "insert into public.rt_bound_grants(org_id,version_id,node_id,reviewer,allowed,action_limit,expires_at) values($1,$2,$3,$4,$5,$6,$7)",
        [o.org, id, n.id, o.user, hashes, c.limit, input.expiresAt],
      );
      return;
    }
    if (containsBinding(a.args) || actionHash(a, a.args) !== input.actionHash)
      throw new Error("Review this operation");
    await tx.query(
      "insert into public.rt_recurring_approvals(org_id,version_id,node_id,action_hash,reviewer,expires_at) values($1,$2,$3,$4,$5,$6) on conflict do nothing",
      [o.org, id, n.id, input.actionHash, o.user, input.expiresAt],
    );
  });
}
