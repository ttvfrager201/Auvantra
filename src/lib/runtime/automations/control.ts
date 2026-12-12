import type { Db } from "../db";
import { hash, type Json } from "../effects";
import { planTask } from "../alex/planner";
import { capabilities } from "../alex/router";
import { claimTurn } from "../alex/turns";
import { lockLease, release, type Lease } from "../store";
import { actionOf, loadCatalog, type Authority } from "../validator";
import type { Services } from "../dispatch";
import {
  compile,
  save,
  settings,
  version,
  type Owner,
  type Spec,
  type Trigger,
  type Version,
} from "./compiler";
import { fromDefinition } from "./legacy";
import { deterministicIntent, enforcePolicy } from "../../intent-policy";
export function repairEnvelope(previous: Spec, candidate: Spec) {
  const key = (n: Spec["plan"]["nodes"][number]) => {
    const a = actionOf(n);
    return a ? hash([a.toolkit, a.tool, a.version, a.account, n.effect]) : null;
  };
  const permitted = new Set(previous.plan.nodes.map(key));
  if (
    candidate.plan.scopes.some((s) => !previous.plan.scopes.includes(s)) ||
    candidate.plan.nodes.some((n) => !permitted.has(key(n))) ||
    hash(previous.trigger) !== hash(candidate.trigger)
  )
    throw new Error("Repair exceeds the reviewed authorization");
  for (const [k, v] of Object.entries(candidate.plan.limits))
    if (v > previous.plan.limits[k as keyof typeof candidate.plan.limits])
      throw new Error("Repair exceeds reviewed limits");
}
export async function propose(
  db: Db,
  o: Owner,
  input: {
    objective: string;
    key: string;
    legacy?: unknown;
    compiled?: Pick<Spec, "plan" | "name" | "trigger">;
    previous?: Version;
    repairRun?: string;
    trigger?: Trigger;
    restrict?: (a: Authority) => Authority;
    validate?: (spec: Spec) => void;
  },
  servicesFor: (l: Lease) => Promise<Services>,
) {
  const limits = await settings(db, o.org);
  if (!limits) throw new Error("Automations disabled");
  const fixed = deterministicIntent(input.objective);
  if (fixed) enforcePolicy(fixed);
  const identity = hash(["workflow-proposal", o.user, input.key]);
  const [run] = await db.query<{
    id: string;
    objective: string;
    agent_id: string;
  }>(
    `insert into public.rt_runs(org_id,user_id,agent_id,kind,private_chat,request_key,objective,budget)
 select $1,$2,$3,'task',true,$4,$5,$6 where public.rt_subject($1)=$2 on conflict(org_id,request_key) do update set request_key=excluded.request_key returning id,objective,agent_id`,
    [o.org, o.user, o.agent, identity, input.objective, JSON.stringify(limits)],
  );
  if (!run || run.objective !== input.objective || run.agent_id !== o.agent)
    throw new Error("Proposal identity changed");
  const [saved] = await db.query<{ details: { version: string } }>(
    "select details from public.rt_automation_imports where org_id=$1 and owner_id=$2 and source='proposal' and source_key=$3",
    [o.org, o.user, run.id],
  );
  if (saved) return version(db, o, saved.details.version);
  const l = await claimTurn(db, o.org, run.id, crypto.randomUUID());
  if (!l) throw new Error("Proposal already in progress or awaiting review");
  try {
    await db.transaction(async (tx) => {
      await lockLease(tx, l);
      await tx.query(
        "insert into public.rt_steps(org_id,run_id,node_id,kind,status) values($1,$2,'compiler','controller','succeeded') on conflict do nothing",
        [o.org, l.id],
      );
    });
    const services = await servicesFor(l),
      catalog = await loadCatalog(db, o.org);
    const live = await services.authority(o.org),
      auth = input.restrict ? input.restrict(live) : live;
    if (auth.org !== o.org) throw new Error("Wrong authority");
    let spec: Spec;
    if (input.compiled) {
      if (!input.previous) throw new Error("Missing original workflow");
      spec = compile(
        input.compiled.name,
        input.compiled.plan,
        input.compiled.trigger,
        catalog,
        auth,
      );
    } else if (input.legacy)
      spec = fromDefinition(input.legacy, catalog, auth, input.trigger);
    else {
      let evidence: Json = null;
      if (input.repairRun) {
        if (!input.previous) throw new Error("Missing original version");
        const rows = await db.query<{
          verification: Json;
          validation: boolean;
          uncertain: boolean;
        }>(
          `select r.verification,exists(select 1 from public.rt_effects e where e.org_id=r.org_id and e.run_id=r.id and error_class='validation') validation,
 exists(select 1 from public.rt_effects e where e.org_id=r.org_id and e.run_id=r.id and (e.status in ('unknown','dispatched') or e.error_class in ('retryable','auth_expired','permission'))) uncertain from public.rt_runs r
 where org_id=$1 and id=$2 and user_id=public.rt_subject($1) and workflow_version_id=$3 and status in ('blocked','partial','failed')`,
          [o.org, input.repairRun, input.previous.id],
        );
        const r = rows[0],
          failures =
            (r?.verification as { failures?: { reason: string }[] })
              ?.failures ?? [];
        if (
          !r ||
          r.uncertain ||
          (!r.validation &&
            !failures.some((f) =>
              ["schema_changed", "invalid_arguments"].includes(f.reason),
            ))
        )
          throw new Error("Failure requires recovery or reconciliation");
        evidence = {
          original: input.previous.spec.plan,
          diagnostics: r.verification,
        };
      }
      if (!services.gateway) throw new Error("Gateway unavailable");
      let name = input.objective.slice(0, 120),
        trigger: Trigger = input.trigger ?? { kind: "manual" };
      const plan = await planTask(
        {
          db,
          lease: l,
          node: "compiler",
          transport: services.gateway,
          capMicros: limits.costMicros,
        },
        input.objective,
        [],
        capabilities(catalog, auth),
        auth,
        evidence,
        {
          operation: input.repairRun ? "repair/" + input.repairRun : "compile",
          metadata(n, t) {
            name = n;
            trigger = input.trigger ?? t;
          },
        },
      );
      spec = compile(name, plan, trigger, catalog, auth);
      if (input.repairRun && input.previous)
        repairEnvelope(input.previous.spec, spec);
    }
    input.validate?.(spec);
    const result = await db.transaction(async (tx) => {
      const v = await save(tx, o, spec, {
        lease: l,
        workflow: input.previous?.workflow_id,
        base: input.previous?.id,
        source: "proposal/" + run.id,
      });
      await tx.query(
        "insert into public.rt_automation_imports(org_id,owner_id,source,source_key,digest,details) values($1,$2,'proposal',$3,$4,$5)",
        [o.org, o.user, l.id, v.spec_hash, JSON.stringify({ version: v.id })],
      );
      await tx.query(
        "update public.rt_runs set status='completed',lease_until=null,lease_owner=null where org_id=$1 and id=$2",
        [o.org, l.id],
      );
      return v;
    });
    return result;
  } catch (error) {
    await release(db, l, "blocked").catch(() => {});
    throw error;
  }
}
