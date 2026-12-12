import {
  occurrenceKey,
  owner,
  scheduleOwner,
  afterOccurrence,
} from "../ownership";
import { workCreditPolicy } from "../../work-credit-policy";
import type { Db, Queries } from "../db";
import { hash, type Json } from "../effects";

import {
  contractDigest,
  compile,
  settings,
  version,
  type Owner,
  type Version,
} from "./compiler";
import { admitPlan, tick } from "../executor";
import { actionOf, catalogTool, loadCatalog } from "../validator";
import type { Services } from "../dispatch";
import { type Lease, lockLease } from "../store";
import { cleanData } from "../alex/context";
import { enforceActionScope } from "../../action-scope";
import { invitationPolicy, enforcePolicy } from "../../intent-policy";

async function enqueue(
  tx: Queries,
  o: Owner,
  v: Version,
  key: string,
  kind: "event" | "scheduled" | "task",
  trigger: string | null,
  occurrence: string,
) {
  if (
    v.lifecycle !== "active" ||
    v.current_version !== v.id ||
    !(await settings(tx, o.org))
  )
    throw new Error("Workflow inactive");
  const [f] = await tx.query<{ automations: boolean }>(
    "select automations from public.rt_rollout where org_id=$1",
    [o.org],
  );
  if (f && !f.automations) throw new Error("New automations paused");
  const executionKey = occurrenceKey(v.source_key ?? v.workflow_id, occurrence);
  if ((await owner(tx, o.org, executionKey, "runtime")) !== "runtime")
    throw new Error("Occurrence belongs to legacy execution");
  const [row] = await tx.query<{ id: string }>(
    `insert into public.rt_runs(org_id,user_id,agent_id,kind,workflow_version_id,trigger_id,request_key,objective,budget,private_chat,migration_key)
 select $1,$2,$3,$4,$5,$6,$7,$8,$9,true,$11 where $2=public.rt_subject($1) and exists(select 1 from public.rt_workflow_reviews where org_id=$1 and version_id=$5 and reviewer=$2 and spec_hash=$10)
 on conflict(org_id,request_key) do nothing returning id`,
    [
      o.org,
      o.user,
      v.agent_id,
      kind,
      v.id,
      trigger,
      key,
      v.spec.plan.objective,
      JSON.stringify(v.spec.plan.limits),
      v.spec_hash,
      executionKey,
    ],
  );
  if (row) {
    const policy = workCreditPolicy();
    const [budget] = await tx.query<{ ok: boolean }>(
      `select (b.budgets->>'orgPeriodMicros')::bigint>coalesce((select sum(coalesce(actual_micros,upper_micros)) from public.rt_spend_attempts a where a.org_id=b.org_id and not a.sponsored and a.period_start>=public.rt_period(b.org_id)),0) ok from public.rt_routing_policy b where org_id=$1 order by version desc limit 1`,
      [o.org],
    );
    const [allowance] = budget?.ok
      ? await tx.query<{ ok: boolean }>(
          "select public.rt_automation_allowance($1,$2,$3,$4) ok",
          [o.org, row.id, policy.id, JSON.stringify(policy.definition)],
        )
      : [];
    if (!allowance?.ok) {
      await tx.query(
        "update public.rt_runs set status='partial',verification=$3 where org_id=$1 and id=$2",
        [
          o.org,
          row.id,
          JSON.stringify({
            status: "partial",
            failures: [
              {
                criterion: "budget",
                reason: "Insufficient spending or workflow allowance",
              },
            ],
          }),
        ],
      );
      await tx.query(
        "insert into public.rt_events(org_id,run_id,type,data) values($1,$2,'automation_budget',$3)",
        [o.org, row.id, JSON.stringify({ state: "partial" })],
      );
    }
    return row.id;
  }
  const [prior] = await tx.query<{ id: string }>(
    "select id from public.rt_runs where org_id=$1 and user_id=public.rt_subject($1) and workflow_version_id=$2 and request_key=$3",
    [o.org, v.id, key],
  );
  if (!prior) throw new Error("Workflow review required");
  return prior.id;
}
export function manualRun(db: Db, o: Owner, id: string, key: string) {
  if (!key.trim()) throw new Error("Missing run identity");
  return db.transaction(async (tx) =>
    enqueue(
      tx,
      o,
      await version(tx, o, id, true),
      hash(["manual", o.user, id, key]),
      "task",
      null,
      key.startsWith("run/")
        ? "manual:" + key.slice(4)
        : key.startsWith("test/")
          ? "test:" + key.slice(5)
          : key,
    ),
  );
}
interface Occurrence {
  id: string;
  workflow_version_id: string;
  next_fire_at: Date | null;
  composio_trigger_id: string | null;
}
async function occurrence(
  tx: Queries,
  o: Owner,
  v: Version,
  t: Occurrence,
  fire: string,
  kind: "event" | "scheduled",
  payload: Json,
  skip = false,
) {
  const [event] = await tx.query<{ id: string }>(
    "insert into public.rt_trigger_events(org_id,trigger_id,fire_key,payload,workflow_id) values($1,$2,$3,$4,$5) on conflict do nothing returning id",
    [
      o.org,
      t.id,
      fire,
      JSON.stringify(payload),
      kind === "event" ? v.workflow_id : null,
    ],
  );
  if (!event || skip) return null;
  const run = await enqueue(
    tx,
    o,
    v,
    hash(["trigger", t.id, fire]),
    kind,
    t.id,
    (kind === "event" ? "event:" : "schedule:") + fire,
  );
  await tx.query(
    "update public.rt_trigger_events set run_id=$3 where org_id=$1 and id=$2",
    [o.org, event.id, run],
  );
  return run;
}
export function scheduleDue(db: Db, o: Owner, id: string, now = new Date()) {
  return db.transaction(async (tx) => {
    if (!(await settings(tx, o.org, true))) return null;
    const [t] = await tx.query<Occurrence>(
      `select t.* from public.rt_triggers t join public.rt_workflows w on (w.org_id,w.current_version)=(t.org_id,t.workflow_version_id)
   where t.org_id=$1 and t.id=$2 and w.owner_id=$3 and w.owner_id=public.rt_subject($1) and w.lifecycle='active' and t.kind='schedule' and t.next_fire_at<=$4 for update of w,t skip locked`,
      [o.org, id, o.user, now],
    );
    if (!t?.next_fire_at) return null;
    const v = await version(tx, o, t.workflow_version_id);
    if (v.spec.trigger.kind !== "schedule") throw new Error("Invalid trigger");
    const source = v.source_key ?? v.workflow_id,
      fire = new Date(t.next_fire_at).toISOString();
    const chosen = await scheduleOwner(
      tx,
      o.org,
      occurrenceKey(source, "schedule:" + fire),
      "runtime",
      source.startsWith("import/"),
    );
    const [rollout] = await tx.query<{ automations: boolean }>(
      "select automations from public.rt_rollout where org_id=$1",
      [o.org],
    );
    if (chosen !== "runtime" || (rollout && !rollout.automations)) {
      await tx.query(
        "update public.rt_triggers set next_fire_at=$3 where org_id=$1 and id=$2",
        [
          o.org,
          id,
          new Date(
            afterOccurrence(
              v.spec.trigger.schedule,
              new Date(t.next_fire_at).getTime(),
              now.getTime(),
            ),
          ),
        ],
      );
      return null;
    }
    const [busy] = await tx.query(
      "select id from public.rt_runs where org_id=$1 and workflow_version_id in (select id from public.rt_workflow_versions where org_id=$1 and workflow_id=$2) and status in ('queued','running','blocked','waiting_reconnection') limit 1",
      [o.org, v.workflow_id],
    );
    // Record one due instant, then jump beyond now. Never build a backlog of skipped periods.
    if (!busy) {
      await tx.query(
        "select pg_advisory_xact_lock(hashtextextended($1,2811))",
        [o.org],
      );
      const [capacity] = await tx.query<{ free: boolean }>(
        "select count(*) < (public.ai_current_plan($1)).concurrent_jobs as free from public.rt_runs where org_id=$1 and ((status='running' and lease_until>clock_timestamp()) or (status='queued' and workflow_version_id is not null))",
        [o.org],
      );
      if (!capacity.free) return null;
    }
    const run = await occurrence(
      tx,
      o,
      v,
      t,
      new Date(t.next_fire_at).toISOString(),
      "scheduled",
      null,
      !!busy,
    );
    await tx.query(
      "update public.rt_triggers set next_fire_at=$3 where org_id=$1 and id=$2",
      [
        o.org,
        id,
        new Date(
          afterOccurrence(
            v.spec.trigger.schedule,
            new Date(t.next_fire_at).getTime(),
            now.getTime(),
          ),
        ),
      ],
    );
    return run;
  });
}
export interface VerifiedEvent {
  instance: string;
  account: string;
  providerUser: string;
  type: string;
  key: string;
  payload: unknown;
}
export async function acceptEvent(
  db: Db,
  o: Owner,
  id: string,
  event: VerifiedEvent,
) {
  if (
    !event.key ||
    event.key.length > 512 ||
    !event.payload ||
    typeof event.payload !== "object" ||
    Array.isArray(event.payload) ||
    event.providerUser !== "agentos:" + o.org + ":" + o.user
  )
    throw new Error("Invalid event identity or payload");
  return db.transaction(async (tx) => {
    const [t] = await tx.query<Occurrence>(
      "select * from public.rt_triggers where org_id=$1 and id=$2 and composio_trigger_id=$3",
      [o.org, id, event.instance],
    );
    if (!t) throw new Error("Event source mismatch");
    const v = await version(tx, o, t.workflow_version_id, true),
      trigger = v.spec.trigger;
    if (
      trigger.kind !== "event" ||
      trigger.account !== event.account ||
      trigger.eventType !== event.type
    )
      throw new Error("Event binding mismatch");
    if (v.lifecycle !== "active" || v.current_version !== v.id) return null;
    if (!(await settings(tx, o.org))) {
      await tx.query(
        "insert into public.rt_trigger_events(org_id,workflow_id,trigger_id,fire_key,payload,held) values($1,$2,$3,$4,$5,true) on conflict do nothing",
        [
          o.org,
          v.workflow_id,
          t.id,
          event.key,
          JSON.stringify(cleanData(event.payload as Json)),
        ],
      );
      return null;
    }
    return occurrence(
      tx,
      o,
      v,
      t,
      event.key,
      "event",
      cleanData(event.payload as Json),
    );
  });
}
export function resumeHeldEvent(db: Db, o: Owner, event: string) {
  return db.transaction(async (tx) => {
    if (!(await settings(tx, o.org))) return null;
    const [e] = await tx.query<{
      id: string;
      trigger_id: string;
      workflow_version_id: string;
      fire_key: string;
    }>(
      "select e.id,e.trigger_id,t.workflow_version_id,e.fire_key from public.rt_trigger_events e join public.rt_triggers t on (t.org_id,t.id)=(e.org_id,e.trigger_id) where e.org_id=$1 and e.id=$2 and e.held for update of e skip locked",
      [o.org, event],
    );
    if (!e) return null;
    const v = await version(tx, o, e.workflow_version_id, true);
    if (v.lifecycle !== "active" || v.current_version !== v.id) return null;
    const run = await enqueue(
      tx,
      o,
      v,
      hash(["trigger", e.trigger_id, e.fire_key]),
      "event",
      e.trigger_id,
      "event:" + e.fire_key,
    );
    await tx.query(
      "update public.rt_trigger_events set run_id=$3,held=false where org_id=$1 and id=$2",
      [o.org, event, run],
    );
    return run;
  });
}
export async function runTick(db: Db, l: Lease, services: Services) {
  const [r] = await db.query<{
    workflow_version_id: string;
    user_id: string;
    plan_hash: string | null;
  }>(
    "select workflow_version_id,user_id,plan_hash from public.rt_runs where org_id=$1 and id=$2 and user_id=public.rt_subject($1)",
    [l.org_id, l.id],
  );
  if (!r?.workflow_version_id) throw new Error("Compiled workflow unavailable");
  const v = await version(
    db,
    { org: l.org_id, user: r.user_id },
    r.workflow_version_id,
  );
  try {
    const approved = await db.query(
      "select version_id from public.rt_workflow_reviews where org_id=$1 and version_id=$2 and reviewer=$3 and spec_hash=$4",
      [l.org_id, v.id, r.user_id, v.spec_hash],
    );
    const limits = await settings(db, l.org_id, true);
    if (!limits || !approved.length) throw new Error("permission");
    const bounded: Services = {
      ...services,
      async authority(org) {
        const a = await services.authority(org);
        if (a.org !== l.org_id) throw new Error("permission");
        return {
          ...a,
          limits: Object.fromEntries(
            Object.entries(limits).map(([k, val]) => [
              k,
              Math.min(val, a.limits[k as keyof typeof limits]),
            ]),
          ) as typeof limits,
        };
      },
      checkAction(a, args, write) {
        services.checkAction?.(a, args, write);
        enforceActionScope(v.spec.plan.objective, v.spec.plan.objective, {
          toolkit: a.toolkit,
          tool: a.tool,
          args,
          write,
        });
        const p = invitationPolicy(v.spec.plan.objective, a.tool, args);
        if (p) enforcePolicy(p);
      },
    };
    const catalog = await loadCatalog(db, l.org_id);
    for (const n of v.spec.plan.nodes) {
      const a = actionOf(n);
      if (!a) continue;
      const t = catalogTool(catalog, a);
      if (!t || contractDigest(a, t) !== v.spec.contracts[n.id])
        throw new Error("schema_changed");
    }
    const fresh = compile(
      v.spec.name,
      v.spec.plan,
      v.spec.trigger,
      catalog,
      await bounded.authority(l.org_id),
      v.spec.legacy,
    );
    if (
      hash(fresh.contracts) !== hash(v.spec.contracts) ||
      hash(v.spec as unknown as Json) !== v.spec_hash
    )
      throw new Error("schema_changed");
    if (!r.plan_hash) {
      const issues = await admitPlan(db, l, v.spec.plan, bounded);
      if (issues.length) throw new Error("invalid_arguments");
    }
    return await tick(db, l, bounded);
  } catch (error) {
    const [state] = await db.query<{ status: string }>(
      "select status from public.rt_runs where org_id=$1 and id=$2",
      [l.org_id, l.id],
    );
    if (state?.status !== "running") return state.status;
    const reason =
      error instanceof Error &&
      ["schema_changed", "invalid_arguments"].includes(error.message)
        ? error.message
        : "permission_or_contract";
    return db.transaction(async (tx) => {
      await lockLease(tx, l);
      await tx.query(
        "update public.rt_runs set status='blocked',verification=$3,lease_owner=null,lease_until=null where org_id=$1 and id=$2",
        [
          l.org_id,
          l.id,
          JSON.stringify({
            status: "blocked",
            failures: [{ criterion: "workflow_contract", reason }],
          }),
        ],
      );
      return "blocked";
    });
  }
}
