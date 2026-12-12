import { registerTrigger } from "@/lib/runtime/ownership";
import { memberDb as runtimeMemberDb } from "@/lib/runtime/member-db";
import { PlanSchema } from "@/lib/runtime/plan";
import {
  recurringReviewSchema,
  triggerSchema,
} from "@/lib/runtime/automations/compiler";
import {
  enabled as automationEnabled,
  listings,
  workflowCommand,
} from "@/lib/runtime/automations/http";
import { bindModelScope } from "@/lib/model-context";
import { setWorkflowResources } from "@/lib/workflow-entitlements";
import { requireSafeIntent } from "@/lib/intent-gate";
import { IntentPolicyError } from "@/lib/intent-policy";
import { z } from "zod";
import { readWorkflowBody } from "@/lib/workflows/http";
import { requireViewer, AppError, rateLimit } from "@/lib/auth";
import { trustedRequestOrigin } from "@/lib/request-origin";
import { createClient } from "@/lib/supabase/server";
import { listAgents } from "@/lib/supabase/agents";
import { definitionSchema } from "@/lib/workflows/schema";
import {
  workflowStore,
  proposeWorkflow,
  rejectSecrets,
} from "@/lib/workflows/services";
import { getComposio, composioUserId } from "@/lib/composio";
import { loadWorkspace } from "@/lib/workspace";
import { WorkflowFault } from "@/lib/workflows/engine";
import { meterWorkspace, workspaceEntitlement } from "@/lib/billing";
import { workerDatabase } from "@/lib/workflows/services";
export const runtime = "nodejs";
export const maxDuration = 60;
function failure(error: unknown) {
  if (error instanceof IntentPolicyError)
    return Response.json(
      { error: error.message, policy: error.policy },
      { status: 403 },
    );
  if (error instanceof WorkflowFault)
    return Response.json(
      { error: error.message },
      { status: error.retry ? 503 : 422 },
    );
  if (error instanceof z.ZodError)
    return Response.json(
      {
        error: "Invalid workflow input.",
        issues: error.issues.map((i) => ({ path: i.path, message: i.message })),
      },
      { status: 400 },
    );
  return Response.json(
    {
      error:
        error instanceof AppError
          ? error.message
          : "Workflow request could not be completed. Check service configuration and try again.",
    },
    { status: error instanceof AppError ? error.status : 503 },
  );
}
export async function GET() {
  try {
    const user = await requireViewer();
    const agents = await listAgents(await createClient(), user.orgId);
    const plan = await workspaceEntitlement(workerDatabase(), user);
    const legacy = workflowStore().snapshot(user, plan.historyDays);
    const rt = (await automationEnabled(await createClient(), user.orgId))
      ? await listings(user)
      : null;
    return Response.json(
      {
        ...legacy,
        ...(rt
          ? {
              workflows: [...rt.workflows, ...legacy.workflows],
              runs: [...rt.runs, ...legacy.runs],
              steps: [...rt.steps, ...legacy.steps],
              approvals: [...rt.approvals, ...legacy.approvals],
              audit: [...rt.audit, ...legacy.audit],
            }
          : {}),
        agents,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return failure(e);
  }
}
const command = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    id: z.uuid().optional(),
    definition: definitionSchema,
    confirmAutomatic: z.boolean().default(false),
  }),
  z.object({ action: z.enum(["activate", "pause", "resume"]), id: z.uuid() }),
  z.object({
    action: z.enum(["run", "test"]),
    id: z.uuid(),
    key: z.string().min(8).max(100),
  }),
  z.object({ action: z.literal("cancel"), id: z.uuid() }),
  z.object({ action: z.literal("decide"), id: z.uuid(), approve: z.boolean() }),
  z.object({
    action: z.literal("propose"),
    prompt: z.string().min(10).max(4000),
    employeeId: z.uuid(),
    existing: definitionSchema.optional(),
    workflowId: z.uuid().optional(),
  }),
  z.object({
    action: z.literal("registerTrigger"),
    id: z.uuid(),
    slug: z.string().regex(/^[A-Z0-9_]{3,150}$/),
    accountId: z.string().min(1).max(150),
    config: z.record(z.string(), z.unknown()),
  }),
  z.object({
    action: z.literal("authorizeRecurring"),
    id: z.uuid(),
    digest: z.string().length(64),
    review: recurringReviewSchema,
  }),
  z.object({
    action: z.literal("saveCompiled"),
    id: z.uuid(),
    name: z.string(),
    plan: PlanSchema,
    trigger: triggerSchema,
  }),
  z.object({ action: z.literal("archive"), id: z.uuid() }),
  z.object({ action: z.literal("repair"), id: z.uuid(), runId: z.uuid() }),
  z.object({ action: z.literal("readNotifications") }),
]);
export async function POST(req: Request) {
  try {
    if (!trustedRequestOrigin(req, process.env.APP_URL))
      throw new AppError("Request origin is not allowed.", 403);
    const user = await requireViewer(true);
    bindModelScope(user);
    rateLimit("workflows:" + user.id, 60);
    if (!req.headers.get("content-type")?.startsWith("application/json"))
      throw new AppError("Send JSON.", 415);
    const raw = await readWorkflowBody(req, 100000);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new AppError("Invalid JSON.", 400);
    }
    const body = command.parse(parsed);
    if (
      [
        "save",
        "propose",
        "activate",
        "resume",
        "run",
        "test",
        "registerTrigger",
      ].includes(body.action)
    )
      await workspaceEntitlement(workerDatabase(), user);
    if (await automationEnabled(await createClient(), user.orgId)) {
      const result = await workflowCommand(user, body);
      if (result) return Response.json(result);
    }
    const store = workflowStore();
    if (body.action === "save") {
      await requireSafeIntent(JSON.stringify(body.definition));
      rejectSecrets(body.definition.steps.map((s) => s.arguments));
      if (
        body.definition.approvalMode === "automatic" &&
        !body.confirmAutomatic
      )
        throw new AppError(
          "Explicit confirmation is required for automatic authorization on every saved version.",
          409,
        );
      const w = await loadWorkspace(user);
      if (
        [
          body.definition.employeeId,
          ...body.definition.steps.map((s) => s.employeeId),
        ].some((id) => !w.agents.some((a) => a.id === id))
      )
        throw new AppError("Employee does not belong to this workspace.", 403);
      return Response.json(store.save(user, body.definition, body.id));
    }
    if (
      body.action === "activate" ||
      body.action === "resume" ||
      body.action === "pause"
    ) {
      if (body.action !== "pause") {
        const entitlement = await workspaceEntitlement(workerDatabase(), user);
        const target = definitionSchema.parse(
          JSON.parse(store.get(user, body.id).definition),
        );
        if (target.trigger === "scheduled") {
          const scheduled = store
            .snapshot(user)
            .workflows.filter(
              (w) =>
                w.status === "active" &&
                definitionSchema.parse(JSON.parse(w.definition)).trigger ===
                  "scheduled" &&
                w.id !== body.id,
            ).length;
          if (scheduled >= entitlement.scheduledWorkflows)
            throw new AppError(
              `Your ${entitlement.plan} plan allows ${entitlement.scheduledWorkflows} active scheduled workflows.`,
              429,
            );
        }
        const definition = definitionSchema.parse(
          JSON.parse(store.get(user, body.id).definition),
        );
        await requireSafeIntent(JSON.stringify(definition));
        const employees = await listAgents(await createClient(), user.orgId);
        if (
          [
            definition.employeeId,
            ...definition.steps.map((s) => s.employeeId),
          ].some(
            (id) =>
              !employees.some((a) => a.id === id && a.status === "active"),
          )
        )
          throw new AppError("Choose active employees before activating.", 409);
      }
      const resourceDefinition = definitionSchema.parse(
        JSON.parse(store.get(user, body.id).definition),
      );
      await setWorkflowResources(
        workerDatabase(),
        user,
        body.id,
        resourceDefinition,
        body.action !== "pause",
      );
      store.state(user, body.id, body.action === "pause" ? "paused" : "active");
      return Response.json({ ok: true });
    }
    if (body.action === "run" || body.action === "test") {
      const workflow = store.get(user, body.id);
      if (workflow.status !== "active")
        throw new AppError("Activate this workflow before running it.", 409);
      await requireSafeIntent(workflow.definition);
      await setWorkflowResources(
        workerDatabase(),
        user,
        body.id,
        definitionSchema.parse(JSON.parse(workflow.definition)),
        true,
      );
      if (body.action === "run")
        await meterWorkspace(
          workerDatabase(),
          user,
          "workflow_runs",
          `run:${body.id}:manual:${body.key}`,
        );
      return Response.json(
        store.enqueue(
          user,
          body.id,
          (body.action === "test" ? "test:" : "manual:") + body.key,
        ),
      );
    }
    if (body.action === "cancel") {
      store.cancel(user, body.id);
      return Response.json({ ok: true });
    }
    if (body.action === "decide") {
      store.decide(user, body.id, body.approve);
      return Response.json({ ok: true });
    }
    if (body.action === "readNotifications") {
      store.database
        .prepare(
          "UPDATE wf_notifications SET read_at=? WHERE org_id=? AND user_id=? AND read_at IS NULL",
        )
        .run(Date.now(), user.orgId, user.id);
      return Response.json({ ok: true });
    }
    if (body.action === "propose") {
      await requireSafeIntent(body.prompt);
      rateLimit("workflow-proposals:" + user.id, 5);
      const employees = await listAgents(await createClient(), user.orgId);
      if (!employees.some((a) => a.id === body.employeeId))
        throw new AppError("Employee not found.", 404);
      const accounts = await getComposio().connectedAccounts.list({
        userIds: [composioUserId(user)],
        statuses: ["ACTIVE"],
        accountType: "PRIVATE",
        limit: 100,
      });
      if (body.workflowId) store.get(user, body.workflowId);
      const proposal = await proposeWorkflow(
        body.prompt,
        body.employeeId,
        accounts.items.filter((a) => !a.isDisabled).map((a) => a.toolkit.slug),
        AbortSignal.timeout(45000),
        body.existing,
        user,
      );
      proposal.accounts = [
        ...new Set(proposal.steps.map((s) => s.toolkit)),
      ].flatMap((toolkit) => {
        const matches = accounts.items.filter(
          (a) => a.toolkit.slug === toolkit && !a.isDisabled,
        );
        if (matches.length !== 1)
          throw new AppError(
            "Connect exactly one account for " +
              toolkit +
              " before saving this workflow.",
            409,
          );
        return [{ toolkit, accountId: matches[0].id }];
      });
      const saved = store.save(user, proposal, body.workflowId);
      return Response.json({ ...proposal, draftId: saved.id });
    }
    if (body.action === "registerTrigger") {
      const plan = await workspaceEntitlement(workerDatabase(), user);
      if (plan.triggers === 0)
        throw new AppError(
          "App event triggers require a paid plan. Free includes daily scheduling.",
          402,
        );
      const w = store.get(user, body.id);
      if (w.status === "active" || JSON.parse(w.definition).trigger !== "event")
        throw new AppError(
          "Choose an event trigger and pause the workflow before registering.",
          409,
        );
      if (!process.env.COMPOSIO_WEBHOOK_SECRET)
        throw new AppError(
          "Configure the Composio webhook subscription and signing secret first.",
          503,
        );
      rejectSecrets(body.config);
      const accounts = await getComposio().connectedAccounts.list({
        userIds: [composioUserId(user)],
        statuses: ["ACTIVE"],
        accountType: "PRIVATE",
        limit: 100,
      });
      const a = accounts.items.find(
        (a) => a.id === body.accountId && !a.isDisabled,
      );
      if (!a) throw new AppError("Connected account not found.", 403);
      const type = await getComposio().triggers.getType(body.slug, {
        signal: AbortSignal.timeout(20000),
      });
      if (type.toolkit.slug !== a.toolkit.slug)
        throw new AppError("Trigger and connected app do not match.", 400);
      const reservation = `pending:${Date.now()}:${w.id}`;
      store.atomic(() => {
        const current = store.get(user, w.id);
        if (current.status === "active")
          throw new AppError("Pause the workflow before registering.", 409);
        const existing = store.database
          .prepare("SELECT instance_id FROM wf_triggers WHERE workflow_id=?")
          .get(w.id) as { instance_id: string } | undefined;
        if (
          existing?.instance_id.startsWith("pending:") &&
          Number(existing.instance_id.split(":")[1]) < Date.now() - 120000
        )
          store.database
            .prepare("DELETE FROM wf_triggers WHERE workflow_id=?")
            .run(w.id);
        else if (existing)
          throw new AppError(
            "A trigger is registered or registration is in progress. Retry an interrupted registration after two minutes.",
            409,
          );
        if (
          store.database
            .prepare(
              "SELECT 1 FROM wf_triggers WHERE account_id=? AND provider_user_id=? AND slug=?",
            )
            .get(a.id, composioUserId(user), body.slug)
        )
          throw new AppError(
            "This event source already belongs to another workflow. Use a different trigger or account.",
            409,
          );
        store.database
          .prepare("INSERT INTO wf_triggers VALUES(?,?,?,?,?)")
          .run(w.id, reservation, a.id, composioUserId(user), body.slug);
      });
      let result;
      try {
        result = await registerTrigger(
          runtimeMemberDb(user.id),
          user.orgId,
          "legacy",
          a.id,
          body.slug,
          () =>
            getComposio()
              .getClient()
              .withOptions({ maxRetries: 0 })
              .triggerInstances.upsert(
                body.slug,
                {
                  connected_account_id: a.id,
                  user_id: composioUserId(user),
                  trigger_config: body.config ?? {},
                },
                { signal: AbortSignal.timeout(20000) },
              )
              .then((r) => ({ triggerId: r.trigger_id })),
          (r) => !!r.triggerId,
        );
        store.database
          .prepare(
            "UPDATE wf_triggers SET instance_id=? WHERE workflow_id=? AND instance_id=?",
          )
          .run(result.triggerId, w.id, reservation);
      } catch (error) {
        store.database
          .prepare(
            "DELETE FROM wf_triggers WHERE workflow_id=? AND instance_id=?",
          )
          .run(w.id, reservation);
        throw error;
      }
      store.audit(user, "trigger.registered", w.id);
      return Response.json({ ok: true, triggerId: result.triggerId });
    }
    throw new AppError("Unknown command.");
  } catch (e) {
    return failure(e);
  }
}
