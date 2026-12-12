import type { Viewer } from "../../types";
import type { Version } from "./compiler";
import type { Queries } from "../db";
import type { Owner, Spec } from "./compiler";
import { cardDefinition } from "./legacy";
export async function snapshot(db: Queries, o: Pick<Owner, "org" | "user">) {
  const ids = [o.org, o.user],
    own = "w.org_id=$1 and w.owner_id=$2 and w.owner_id=public.rt_subject($1)";
  const workflows = await db.query<{
    id: string;
    workflow_id: string;
    version: number;
    spec: Spec;
    spec_hash: string;
    employee_id: string;
    status: string;
    created_at: Date;
    next_at: Date | null;
  }>(
    `select v.id,w.id workflow_id,v.version,v.spec,v.spec_hash,w.agent_id employee_id,case when v.id=w.pending_version then 'draft' else w.lifecycle end status,w.created_at,t.next_fire_at next_at
 from public.rt_workflows w join public.rt_workflow_versions v on v.org_id=w.org_id and v.id in (w.current_version,w.pending_version) left join public.rt_triggers t on (t.org_id,t.workflow_version_id)=(v.org_id,v.id)
 where ${own} and w.lifecycle<>'archived' order by v.created_at desc`,
    ids,
  );
  const cards = workflows.map((w) => ({
    id: w.id,
    workflow_id: w.workflow_id,
    org_id: o.org,
    user_id: o.user,
    employee_id: w.employee_id,
    version: w.version,
    name: w.spec.name,
    status: w.status,
    definition: JSON.stringify(cardDefinition(w.spec, w.employee_id)),
    compiled: w.spec,
    spec_hash: w.spec_hash,
    created_at: new Date(w.created_at).getTime(),
    updated_at: new Date(w.created_at).getTime(),
    next_at: w.next_at ? new Date(w.next_at).getTime() : null,
  }));
  const rows = await db.query<{
    id: string;
    workflow_id: string;
    version: number;
    employee_id: string;
    spec: Spec;
    status: string;
    created_at: Date;
    model_calls: number;
    tool_calls: number;
    external_actions: number;
    known_micros: number;
    unknown_costs: number;
    runtime_ms: number;
    retries: number;
    attempts: number;
    request_key: string;
    finished_at: Date | null;
  }>(
    `select r.id,v.id workflow_id,v.version,r.agent_id employee_id,v.spec,case when r.automation_paused then 'paused' else r.status end status,r.created_at,r.attempt attempts,r.request_key,coalesce(usage.model_calls,0) model_calls,coalesce(usage.tool_calls,0) tool_calls,usage.external_actions,usage.known_micros,usage.unknown_costs,usage.retries,ev.finished_at,
 (extract(epoch from coalesce(ev.finished_at,clock_timestamp())-r.created_at)*1000)::float8 runtime_ms from public.rt_runs r join public.rt_workflow_versions v on (v.org_id,v.id)=(r.org_id,r.workflow_version_id) join public.rt_workflows w on (w.org_id,w.id)=(v.org_id,v.workflow_id)
 left join lateral(select count(*) filter(where kind='model')::int model_calls,count(*) filter(where kind='tool')::int tool_calls,count(*) filter(where external_action)::int external_actions,coalesce(sum(actual_micros),0)::float8 known_micros,count(*) filter(where actual_micros is null and state<>'released')::int unknown_costs,count(*) filter(where ordinal>1)::int retries from public.rt_spend_attempts a where a.org_id=r.org_id and a.run_id=r.id and a.state in ('observed','dispatched')) usage on true
 left join lateral(select max(created_at) finished_at from public.rt_events e where e.org_id=r.org_id and e.run_id=r.id and r.status in ('completed','partial','cancelled','failed')) ev on true
 where ${own} and not r.automation_hidden order by r.created_at desc limit 200`,
    ids,
  );
  const children =
    " join public.rt_runs r on (r.org_id,r.id)=(s.org_id,s.run_id) where r.org_id=$1 and r.user_id=$2 and r.user_id=public.rt_subject($1) and r.workflow_version_id is not null and not r.automation_hidden ";
  const approvals = await db.query<{
    id: string;
    run_id: string;
    action_hash: string;
    status: string;
    review: {
      tool: string;
      toolkit: string;
      account: string;
      args: unknown;
      version: string;
    } | null;
    expires_at: Date;
  }>(
    "select s.* from public.rt_approvals s" +
      children +
      "order by s.expires_at desc limit 200",
    ids,
  );
  const steps = await db.query<{
    run_id: string;
    node_id: string;
    status: string;
    projection: unknown;
    kind: string;
    attempts: number;
  }>(
    "select s.* from public.rt_steps s" +
      children +
      "order by r.created_at desc,s.started_at,s.node_id limit 1000",
    ids,
  );
  const events = await db.query<{
    id: number;
    run_id: string;
    type: string;
    data: unknown;
    created_at: Date;
  }>(
    "select s.* from public.rt_events s" +
      children +
      "order by s.id desc limit 300",
    ids,
  );
  const jobs = rows.map((r) => {
    const pending = approvals.find(
        (a) => a.run_id === r.id && a.status === "pending",
      ),
      review = pending?.review;
    const state = {
      outcome: r.status === "partial" ? "partially_completed" : r.status,
      ...(pending && review
        ? {
            pendingHash: pending.action_hash,
            approvalExpires: pending.expires_at,
            pending: {
              ...review,
              accountId: review.account,
              write: true,
              approval: true,
            },
          }
        : {}),
    };
    return {
      ...r,
      organization_id: o.org,
      user_id: o.user,
      objective: r.spec.plan.objective,
      mode: "review",
      status: pending ? "waiting_approval" : r.status,
      definition: cardDefinition(r.spec, r.employee_id),
      state,
      cursor: steps.filter((s) => s.run_id === r.id && s.status === "succeeded")
        .length,
      available_at: r.created_at,
      updated_at: r.finished_at ?? r.created_at,
      error: null,
      parent_id: null,
      schedule:
        r.spec.trigger.kind === "schedule" ? r.spec.trigger.schedule : null,
      next_at: null,
      event_instance: null,
      event_account: null,
      input: null,
      lease_token: null,
    };
  });
  const formattedSteps = steps.map((s) => ({
    ...s,
    job_id: s.run_id,
    position:
      rows
        .find((r) => r.id === s.run_id)
        ?.spec.plan.nodes.findIndex((n) => n.id === s.node_id) ?? 0,
    output: JSON.stringify(s.projection),
    status: s.status === "succeeded" ? "completed" : s.status,
  }));
  return {
    workflows: cards,
    jobs,
    events: events.map((e) => ({
      ...e,
      job_id: e.run_id,
      kind: e.type,
      message: JSON.stringify(e.data),
    })),
    steps: formattedSteps,
    runs: jobs.map((r) => ({
      ...r,
      org_id: o.org,
      created_at: new Date(r.created_at).getTime(),
      finished_at: r.finished_at ? new Date(r.finished_at).getTime() : null,
    })),
    approvals: approvals.map((a) => ({
      ...a,
      action: JSON.stringify(a.review),
      expires_at: new Date(a.expires_at).getTime(),
      position:
        formattedSteps.find((s) => s.run_id === a.run_id)?.position ?? 0,
    })),
    audit: events.map((e) => ({
      ...e,
      action: e.type,
      actor_id: o.user,
      created_at: new Date(e.created_at).getTime(),
    })),
  };
}
export function draftJob(w: Version, v: Pick<Viewer, "orgId" | "id">) {
  return {
    id: w.id,
    organization_id: v.orgId,
    user_id: v.id,
    employee_id: w.agent_id,
    definition: cardDefinition(w.spec, w.agent_id),
    objective: w.spec.plan.objective,
    mode: "review",
    status:
      w.pending_version === w.id
        ? "waiting_approval"
        : w.lifecycle === "active"
          ? "watching"
          : w.lifecycle === "draft"
            ? "waiting_approval"
            : "paused",
    state: {
      pendingHash: w.spec_hash,
      ...(w.lifecycle === "draft" || w.pending_version === w.id
        ? {
            pending: {
              tool: "RUNTIME_ACTIVATE_WORKFLOW",
              toolkit: "runtime",
              accountId: w.workflow_id,
              version: String(w.version),
              args: {
                name: w.spec.name,
                trigger: w.spec.trigger,
                plan: w.spec.plan,
              },
              write: false,
              approval: true,
            },
          }
        : {}),
    },
    manifestHash: w.spec_hash,
    workflow: w.spec,
    created_at: new Date(w.created_at ?? Date.now()).toISOString(),
    cursor: 0,
    model_calls: 0,
    tool_calls: 0,
    external_actions: 0,
    runtime_ms: 0,
    attempts: 0,
  };
}
