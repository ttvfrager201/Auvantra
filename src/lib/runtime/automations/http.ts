import { automaticAction } from "../../workflows/policy";
import { actionOf } from "../validator";
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Viewer } from "../../types";
import { AppError } from "../../security";
import { memberDb } from "../alex/http";
import { liveServices } from "../alex/live";
import { approveAction } from "../dispatch";
import { resumeAfterReconnect } from "../store";
import { connectedIntegrations } from "../../integrations";
import { getComposio, composioUserId } from "../../composio";
import {
  workerDatabase,
  workflowStore,
  rejectSecrets,
} from "../../workflows/services";
import { workspaceEntitlement, assertEmployeeAccess } from "../../billing";
import { definitionSchema, scheduleSchema } from "../../workflows/schema";
import type { JobInput } from "../../jobs/schema";
import { activate, suspend, version, type Trigger } from "./compiler";
import { PlanSchema } from "../plan";
import {
  authorizeRecurring,
  recurringReviewSchema,
  triggerSchema,
} from "./compiler";
import { registerSource } from "./registration";
import { manualRun } from "./runs";
import { cardDefinition } from "./legacy";
export { draftJob } from "./snapshot";
import { draftJob, snapshot } from "./snapshot";
import { propose } from "./control";
import { hash, type Json } from "../effects";
export async function enabled(client: SupabaseClient, org: string) {
  const r = await client
    .from("rt_automation_flags")
    .select("enabled")
    .eq("org_id", org)
    .maybeSingle();
  if (r.error && !["PGRST205", "42P01"].includes(r.error.code))
    throw new AppError("Automation configuration unavailable", 503);
  return r.data?.enabled === true;
}
const owner = (v: Viewer, agent = "") => ({ org: v.orgId, user: v.id, agent });
export function listings(v: Viewer) {
  return snapshot(memberDb(v.id), owner(v));
}
export async function workflowCommand(v: Viewer, raw: unknown) {
  const cmd = z
    .object({
      action: z.string(),
      digest: z.string().optional(),
      review: recurringReviewSchema.optional(),
      plan: PlanSchema.optional(),
      name: z.string().optional(),
      trigger: triggerSchema.optional(),
      id: z.uuid().optional(),
      workflowId: z.uuid().optional(),
      employeeId: z.uuid().optional(),
      key: z.string().optional(),
      prompt: z.string().optional(),
      definition: definitionSchema.optional(),
      approve: z.boolean().optional(),
      confirmAutomatic: z.boolean().optional(),
      runId: z.uuid().optional(),
      accountId: z.string().optional(),
      slug: z.string().optional(),
      config: z.record(z.string(), z.unknown()).optional(),
    })
    .parse(raw);
  const db = memberDb(v.id),
    o = owner(v);
  const [rollout] = await db.query<{ automations: boolean; halted: boolean }>(
    "select automations,halted from public.rt_rollout where org_id=$1",
    [v.orgId],
  );
  if (rollout?.halted) throw new AppError("Executions are paused", 503);
  if (rollout && !rollout.automations && !cmd.id && !cmd.workflowId)
    return null;
  const find = async (id: string | undefined) =>
    id
      ? (
          await db.query<{ id: string }>(
            "select v.id from public.rt_workflow_versions v join public.rt_workflows w on (w.org_id,w.id)=(v.org_id,v.workflow_id) where v.org_id=$1 and w.owner_id=$2 and v.id=$3",
            [o.org, o.user, id],
          )
        )[0]
      : undefined;
  const ref = await find(cmd.id ?? cmd.workflowId);
  if (["save", "propose", "repair", "saveCompiled"].includes(cmd.action)) {
    if ((cmd.id || cmd.workflowId) && !ref) return null;
    const prior = ref ? await version(db, o, ref.id) : undefined;
    const agent =
      cmd.employeeId ?? cmd.definition?.employeeId ?? prior?.agent_id;
    if (!agent) throw new AppError("Employee required", 400);
    await assertEmployeeAccess(workerDatabase(), v, agent);
    if (cmd.definition?.approvalMode === "automatic" && !cmd.confirmAutomatic)
      throw new AppError("Review automatic authorization", 409);
    if (cmd.action === "repair" && (!prior || !cmd.runId))
      throw new AppError("Identify the failed version and run", 400);
    if (
      cmd.action === "saveCompiled" &&
      (!prior || !cmd.plan || !cmd.name || !cmd.trigger)
    )
      throw new AppError("Provide the complete version", 400);
    if (
      cmd.definition &&
      prior &&
      !prior.spec.legacy &&
      hash(cardDefinition(prior.spec, agent) as Json) !==
        hash(cmd.definition as Json)
    )
      throw new AppError(
        "Edit the compiled plan to preserve its dependencies",
        409,
      );
    const compiled =
      cmd.action === "saveCompiled"
        ? { name: cmd.name!, plan: cmd.plan!, trigger: cmd.trigger! }
        : cmd.definition && prior && !prior.spec.legacy
          ? prior.spec
          : undefined;
    const objective =
      compiled?.plan.objective ??
      cmd.prompt ??
      cmd.definition?.originalObjective ??
      prior?.spec.plan.objective ??
      cmd.definition?.name ??
      "";
    const result = await propose(
      db,
      owner(v, agent),
      {
        objective,
        key:
          cmd.action === "repair"
            ? "repair/" + cmd.runId
            : (cmd.key ?? randomUUID()),
        previous: prior,
        legacy: cmd.definition,
        compiled,
        repairRun: cmd.action === "repair" ? cmd.runId : undefined,
        trigger: prior?.spec.trigger,
      },
      (l) => liveServices(db, l, true),
    );
    const definition = cardDefinition(result.spec, agent);
    return cmd.action === "save" || cmd.action === "saveCompiled"
      ? {
          id: result.id,
          name: result.spec.name,
          version: result.version,
          status: "draft",
          definition: JSON.stringify(definition),
        }
      : { ...definition, draftId: result.id };
  }
  if (cmd.action === "decide" || cmd.action === "cancel") {
    const [r] = await db.query<{ id: string; action_hash: string }>(
      cmd.action === "decide"
        ? "select r.id,a.action_hash from public.rt_approvals a join public.rt_runs r on (r.org_id,r.id)=(a.org_id,a.run_id) where r.org_id=$1 and r.user_id=$2 and a.id=$3 and r.workflow_version_id is not null"
        : "select id,'' action_hash from public.rt_runs where org_id=$1 and user_id=$2 and id=$3 and workflow_version_id is not null",
      [o.org, o.user, cmd.id],
    );
    if (!r) return null;
    if (cmd.action === "decide" && cmd.approve) {
      if (!(await approveAction(db, o.org, r.id, cmd.id!, r.action_hash)))
        throw new AppError("Approval expired", 409);
    } else
      await db.transaction(async (tx) => {
        const rows = await tx.query(
          "select id from public.rt_runs where org_id=$1 and id=$2 and user_id=public.rt_subject($1) and status in ('running','queued','blocked','waiting_reconnection') for update",
          [o.org, r.id],
        );
        if (rows.length) {
          if (cmd.action === "decide") {
            const rejected = await tx.query(
              "update public.rt_approvals set status='rejected',decided_by=requested_for where org_id=$1 and id=$2 and requested_for=public.rt_subject($1) and status='pending' and expires_at>now() returning id",
              [o.org, cmd.id],
            );
            if (!rejected.length) throw new Error("Approval unavailable");
          }
          await tx.query("select public.rt_recover_dispatches($1,$2)", [
            o.org,
            r.id,
          ]);
          await tx.query(
            "update public.rt_runs set status='cancelled',lease_owner=null,lease_until=null where org_id=$1 and id=$2",
            [o.org, r.id],
          );
        }
      });
    return { ok: true };
  }
  if (!ref) return null;
  const w = await version(db, o, ref.id),
    who = owner(v, w.agent_id);
  if (cmd.action === "authorizeRecurring" && cmd.digest && cmd.review) {
    await assertEmployeeAccess(workerDatabase(), v, w.agent_id);
    await authorizeRecurring(db, who, w.id, cmd.digest, cmd.review);
    return { ok: true };
  }
  if (["activate", "resume"].includes(cmd.action)) {
    await assertEmployeeAccess(workerDatabase(), v, w.agent_id);
    await activate(db, who, w.id, w.spec_hash);
    return { ok: true };
  }
  if (cmd.action === "pause" || cmd.action === "archive") {
    await suspend(
      db,
      who,
      w.id,
      cmd.action === "pause" ? "paused" : "archived",
    );
    return { ok: true };
  }
  if (cmd.action === "run" || cmd.action === "test") {
    const id = await manualRun(db, who, w.id, cmd.action + "/" + cmd.key);
    return (await snapshot(db, o)).runs.find((r) => r.id === id);
  }
  if (cmd.action === "registerTrigger") {
    const t = w.spec.trigger;
    if (
      t.kind !== "event" ||
      t.account !== cmd.accountId ||
      t.eventType !== cmd.slug ||
      !process.env.COMPOSIO_WEBHOOK_SECRET
    )
      throw new AppError("Event binding unavailable", 409);
    const accounts = await connectedIntegrations(v),
      account = accounts.accounts.find((a) => a.id === t.account);
    if (!account) throw new AppError("Event account mismatch", 403);
    rejectSecrets(cmd.config ?? {});
    if (hash((cmd.config ?? {}) as Json) !== hash(t.config ?? {}))
      throw new AppError(
        "Review the event configuration in a new version first",
        409,
      );
    const other = await workerDatabase()
      .from("ai_job_trigger_sources")
      .select("job_id")
      .eq("account_id", t.account)
      .eq("slug", t.eventType)
      .limit(1);
    if (
      other.error ||
      other.data?.length ||
      workflowStore()
        .database.prepare(
          "select 1 from wf_triggers where account_id=? and slug=?",
        )
        .get(t.account, t.eventType)
    )
      throw new AppError("Event source already reserved or unavailable", 409);
    const client = getComposio().getClient().withOptions({ maxRetries: 0 });
    const triggerId = await registerSource(db, who, w.id, account.slug, {
      async toolkit() {
        return (
          await client.triggersTypes.retrieve(
            t.eventType,
            {},
            { signal: AbortSignal.timeout(15000) },
          )
        ).toolkit.slug;
      },
      async register() {
        if (
          !(await connectedIntegrations(v)).accounts.some(
            (a) => a.id === t.account && a.slug === account.slug,
          )
        )
          throw new AppError("Event account unavailable", 403);
        return (
          await client.triggerInstances.upsert(
            t.eventType,
            {
              connected_account_id: t.account,
              user_id: composioUserId(v),
              trigger_config: t.config ?? {},
            },
            { signal: AbortSignal.timeout(15000) },
          )
        ).trigger_id;
      },
    });
    return { ok: true, triggerId };
  }
  return null;
}
export async function jobCommand(
  v: Viewer,
  cmd: {
    action: string;
    id?: string;
    input?: JobInput;
    expectedHash?: string;
    manifestHash?: string;
    arguments?: Record<string, unknown>;
  },
) {
  const db = memberDb(v.id),
    o = owner(v);
  if (cmd.action === "start" && cmd.input) {
    const [r] = await db.query<{ automations: boolean; halted: boolean }>(
      "select automations,halted from public.rt_rollout where org_id=$1",
      [v.orgId],
    );
    if (r?.halted) throw new AppError("Executions are paused", 503);
    if (r && !r.automations) return null;
    const i = cmd.input,
      ent = await workspaceEntitlement(workerDatabase(), v);
    await assertEmployeeAccess(workerDatabase(), v, i.employeeId);
    if (
      ent.plan === "free" &&
      (i.timing === "event" || (i.timing === "interval" && i.minutes < 1440))
    )
      throw new AppError("Schedule exceeds plan allowance", 402);
    const trigger: Trigger =
      i.timing === "event" && i.event
        ? { kind: "event", account: i.event.accountId, eventType: i.event.slug }
        : i.timing === "once"
          ? { kind: "manual" }
          : {
              kind: "schedule",
              schedule: scheduleSchema.parse({ ...i, kind: i.timing }),
            };
    const result = await propose(
      db,
      owner(v, i.employeeId),
      {
        key: i.key,
        objective: i.objective,
        trigger,
        validate(spec) {
          if (
            spec.plan.nodes.filter((n) => n.kind === "llm").length * 2 >
            i.limits.modelCalls
          )
            throw new AppError(
              "Plan exceeds the approved model allowance",
              409,
            );
          if (i.mode === "review") return;
          const definition = cardDefinition(spec, i.employeeId);
          definition.approvalMode = "automatic";
          definition.authorization = { confirmed: true, scopes: i.scopes };
          for (const [index, node] of spec.plan.nodes.entries()) {
            const a = actionOf(node);
            if (!a || node.effect === "READ") continue;
            if (
              node.kind !== "call" ||
              node.effect !== "WRITE" ||
              !automaticAction(definition, definition.steps[index], {
                ...a,
                accountId: a.account,
                write: true,
                approval: true,
              })
            )
              throw new AppError(
                "The write requires a reviewed destination and operation",
                409,
              );
          }
        },
        restrict: (a) => ({
          ...a,
          limits: {
            ...a.limits,
            steps: Math.min(a.limits.steps, i.limits.steps),
            toolCalls: Math.min(a.limits.toolCalls, i.limits.toolCalls),
            runtimeMs: Math.min(a.limits.runtimeMs, i.limits.runtimeMs),
            externalActions: Math.min(
              a.limits.externalActions,
              i.limits.externalActions ?? a.limits.externalActions,
            ),
          },
          grants: a.grants.filter(
            (g) =>
              i.mode === "review" ||
              i.scopes.some(
                (s) =>
                  s.employeeId === i.employeeId &&
                  s.accountId === g.account &&
                  s.toolkit === g.toolkit &&
                  s.tools.includes(g.tool),
              ),
          ),
        }),
      },
      (l) => liveServices(db, l, true),
    );
    return { job: draftJob(result, v) };
  }
  if (!cmd.id) return null;
  const snap = await snapshot(db, o),
    job = snap.jobs.find((j) => j.id === cmd.id);
  if (!job) {
    const card = snap.workflows.find((w) => w.id === cmd.id);
    if (!card) return null;
    const ver = await version(db, o, card.id);
    if (cmd.action === "approval-preview")
      throw new AppError(
        "Review this workflow version before activation. Each external write requires a separate bound approval.",
        409,
      );
    if (cmd.action === "approve-job" || cmd.action === "approve") {
      if ((cmd.manifestHash ?? cmd.expectedHash) !== ver.spec_hash)
        throw new AppError("Review the exact version", 409);
      await activate(db, owner(v, ver.agent_id), ver.id, ver.spec_hash);
      if (ver.spec.trigger.kind === "manual") {
        const id = await manualRun(
          db,
          owner(v, ver.agent_id),
          ver.id,
          "initial",
        );
        return { job: (await snapshot(db, o)).jobs.find((j) => j.id === id) };
      }
      return { job: draftJob({ ...ver, lifecycle: "active" }, v) };
    }
    if (["delete", "pause", "cancel", "reject"].includes(cmd.action)) {
      await suspend(
        db,
        owner(v, ver.agent_id),
        ver.id,
        cmd.action === "delete" ? "archived" : "paused",
      );
      return cmd.action === "delete"
        ? { deleted: cmd.id }
        : { job: draftJob({ ...ver, lifecycle: "paused" }, v) };
    }
    if (cmd.action === "resume") {
      await activate(db, owner(v, ver.agent_id), ver.id, ver.spec_hash);
      return { job: draftJob({ ...ver, lifecycle: "active" }, v) };
    }
    throw new AppError("Edit the workflow draft before running it", 409);
  }
  if (cmd.action === "approval-preview" || cmd.action === "approve-job") {
    const a = snap.approvals.find(
      (x) =>
        x.run_id === job.id &&
        x.status === "pending" &&
        x.action_hash === cmd.expectedHash,
    );
    if (!a?.review || new Date(a.expires_at).getTime() <= Date.now())
      throw new AppError("Review the current action", 409);
    const q = a.review,
      manifest = {
        jobId: job.id,
        organizationId: o.org,
        userId: o.user,
        jobVersion: job.version,
        objective: job.objective,
        definition: job.definition,
        accountId: q.account,
        toolkit: q.toolkit,
        tool: q.tool,
        resource: { account: q.account },
        operationLabel: q.tool,
        completesJob: false,
        source: "prepared_operations",
        expiresAt: new Date(a.expires_at).toISOString(),
        requestedNames: [],
        actions: [
          {
            tool: q.tool,
            toolkit: q.toolkit,
            accountId: q.account,
            version: q.version,
            args: q.args,
            write: true,
            approval: true,
          },
        ],
        operationLimit: 1,
        limits: job.spec.plan.limits,
        exclusions:
          "Other actions and future occurrences require separate approval.",
      };
    const manifestHash = hash(manifest as Json);
    if (cmd.action === "approval-preview") return { manifest, manifestHash };
    if (
      cmd.manifestHash !== manifestHash ||
      !(await approveAction(db, o.org, job.id, a.id, a.action_hash))
    )
      throw new AppError("The reviewed action changed or expired", 409);
  } else if (cmd.action === "edit") {
    const [a] = await db.query<{ node_id: string }>(
      "select node_id from public.rt_approvals where org_id=$1 and run_id=$2 and requested_for=public.rt_subject($1) and action_hash=$3 and status='pending' and expires_at>now()",
      [o.org, job.id, cmd.expectedHash],
    );
    if (!a || !cmd.arguments)
      throw new AppError("Review the current action", 409);
    const prior = await version(db, o, job.workflow_id),
      plan = structuredClone(prior.spec.plan),
      node = plan.nodes.find((n) => n.id === a.node_id);
    if (node?.kind !== "call")
      throw new AppError("Edit the compiled workflow version", 409);
    rejectSecrets(cmd.arguments);
    node.action.args = z.record(z.string(), z.json()).parse(cmd.arguments);
    const revised = await propose(
      db,
      owner(v, prior.agent_id),
      {
        previous: prior,
        key: hash(["edit", job.id, cmd.expectedHash!, node.action.args]),
        objective: plan.objective,
        compiled: { ...prior.spec, plan },
      },
      (l) => liveServices(db, l, true),
    );
    return { job: draftJob(revised, v) };
  } else if (["pause", "resume", "delete"].includes(cmd.action)) {
    await db.transaction(async (tx) => {
      const [current] = await tx.query<{
        status: string;
        automation_paused: boolean;
      }>(
        "select status,automation_paused from public.rt_runs where org_id=$1 and id=$2 and user_id=public.rt_subject($1) for update",
        [o.org, job.id],
      );
      if (!current) throw new AppError("Job unavailable", 404);
      if (cmd.action === "resume") {
        if (!current.automation_paused)
          throw new AppError("Job requires an approval or reconciliation", 409);
        await tx.query(
          "update public.rt_runs set status='queued',automation_paused=false where org_id=$1 and id=$2",
          [o.org, job.id],
        );
      } else {
        if (
          cmd.action === "pause" &&
          !["queued", "running"].includes(current.status)
        )
          throw new AppError("Only a runnable job can pause", 409);
        await tx.query("select public.rt_recover_dispatches($1,$2)", [
          o.org,
          job.id,
        ]);
        await tx.query(
          cmd.action === "delete"
            ? "update public.rt_runs set automation_hidden=true,lease_owner=null,lease_until=null,status=case when status in ('queued','running','blocked','waiting_reconnection') then 'cancelled' else status end where org_id=$1 and id=$2"
            : "update public.rt_runs set status='blocked',automation_paused=true,lease_owner=null,lease_until=null where org_id=$1 and id=$2",
          [o.org, job.id],
        );
      }
    });
    if (cmd.action === "delete") return { deleted: job.id };
  } else if (cmd.action === "approve" || cmd.action === "reject") {
    const a = snap.approvals.find(
      (x) =>
        x.run_id === cmd.id &&
        x.status === "pending" &&
        x.action_hash === cmd.expectedHash,
    );
    if (!a) throw new AppError("Review the current action", 409);
    await workflowCommand(v, {
      action: "decide",
      id: a.id,
      approve: cmd.action === "approve",
    });
  } else if (cmd.action === "cancel")
    await workflowCommand(v, { action: "cancel", id: job.id });
  else if (cmd.action === "retry" && job.status === "waiting_reconnection") {
    const live = await connectedIntegrations(v);
    const [e] = await db.query<{ id: string; account_id: string }>(
      "select id,account_id from public.rt_effects where org_id=$1 and run_id=$2 and status='failed' and error_class='auth_expired'",
      [o.org, job.id],
    );
    if (
      !e ||
      !live.accounts.some((a) => a.id === e.account_id) ||
      !(await resumeAfterReconnect(db, o.org, job.id, e.id))
    )
      throw new AppError("Verify reconnection first", 409);
  } else
    throw new AppError(
      "Review the workflow version or reconcile this run",
      409,
    );
  return { job: (await snapshot(db, o)).jobs.find((j) => j.id === job.id) };
}
