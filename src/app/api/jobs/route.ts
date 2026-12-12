import { registerTrigger } from "@/lib/runtime/ownership";
import { memberDb as runtimeMemberDb } from "@/lib/runtime/member-db";
import {
  enabled as automationEnabled,
  listings,
  jobCommand,
  draftJob,
} from "@/lib/runtime/automations/http";
import { bindModelScope } from "@/lib/model-context";
import { workspaceEntitlement } from "@/lib/billing";
import { buildJobApproval } from "@/lib/jobs/scoped-approval";
import { validateToolArguments } from "@/lib/workflows/tool-contract";
import { employeeRequest } from "@/lib/employee-intent";
import { requireSafeIntent } from "@/lib/intent-gate";
import {
  IntentPolicyError,
  actionPolicy,
  enforcePolicy,
} from "@/lib/intent-policy";
import {
  releaseCancelledSource,
  releaseCancelledJobSources,
} from "@/lib/jobs/trigger-cleanup";
import { planJobEvent } from "@/lib/jobs/event-plan";
import { z } from "zod";
import { requireViewer, AppError, rateLimit } from "@/lib/auth";
import { trustedRequestOrigin } from "@/lib/request-origin";
import { readWorkflowBody } from "@/lib/workflows/http";
import { createClient } from "@/lib/supabase/server";
import { listAgents } from "@/lib/supabase/agents";
import { jobDefinition } from "@/lib/jobs/definition";
import { WorkflowFault } from "@/lib/workflows/engine";
import { jobInput } from "@/lib/jobs/schema";
import { JobStore, stateError } from "@/lib/jobs/store";
import { jobConnections } from "@/lib/jobs/connections";
import {
  proposeWorkflow,
  workerDatabase,
  workflowServices,
  discoverAuthorizedTools,
  rejectSecrets,
  workflowStore,
} from "@/lib/workflows/services";
import { nextSchedule, scheduleSchema } from "@/lib/workflows/schema";
import { createHash } from "node:crypto";
import { canonical, hash } from "@/lib/workflows/store";
import { routineAction } from "@/lib/workflows/policy";
import { bindSources } from "@/lib/jobs/engine";
import { getComposio, composioUserId } from "@/lib/composio";
export const runtime = "nodejs";
export const maxDuration = 120;
function failure(error: unknown) {
  return Response.json(
    {
      ...(error instanceof IntentPolicyError ? { policy: error.policy } : {}),
      error:
        error instanceof z.ZodError
          ? error.issues.map((i) => i.message).join("; ")
          : error instanceof IntentPolicyError ||
              error instanceof AppError ||
              error instanceof WorkflowFault
            ? error.message
            : "Job request failed.",
    },
    {
      status:
        error instanceof IntentPolicyError
          ? 403
          : error instanceof AppError
            ? error.status
            : error instanceof z.ZodError || error instanceof SyntaxError
              ? 400
              : 503,
    },
  );
}
export async function GET() {
  try {
    const user = await requireViewer(true);

    const client = await createClient();
    const [snapshot, accounts, agents] = await Promise.all([
      new JobStore(client).snapshot(user),
      jobConnections(user),
      listAgents(client, user.orgId),
    ]);
    const rt = (await automationEnabled(client, user.orgId))
      ? await listings(user)
      : null;
    return Response.json(
      {
        ...snapshot,
        ...(rt
          ? {
              jobs: [
                ...rt.jobs,
                ...rt.workflows.map((w) =>
                  draftJob(
                    {
                      id: w.id,
                      workflow_id: w.workflow_id,
                      version: w.version,
                      spec: w.compiled,
                      spec_hash: w.spec_hash,
                      agent_id: w.employee_id,
                      created_at: w.created_at,
                      lifecycle: w.status,
                      current_version: w.id,
                      pending_version: null,
                    },
                    user,
                  ),
                ),
                ...snapshot.jobs,
              ],
              steps: [...rt.steps, ...snapshot.steps],
              events: [...rt.events, ...snapshot.events],
            }
          : {}),
        accounts,
        agents,
        worker: workflowStore().health(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return failure(error);
  }
}
const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), input: jobInput }),
  z.object({
    action: z.literal("scope"),
    objective: z.string().min(10).max(4000),
    employeeId: z.uuid(),
  }),
  z.object({ action: z.literal("events") }),
  z.object({
    action: z.enum(["approval-preview", "approve-job"]),
    id: z.uuid(),
    expectedHash: z.string(),
    manifestHash: z.string().optional(),
  }),
  z.object({
    action: z.enum([
      "pause",
      "resume",
      "cancel",
      "retry",
      "approve",
      "reject",
      "delete",
    ]),
    id: z.uuid(),
    expectedHash: z.string().optional(),
  }),
  z.object({
    action: z.literal("edit"),
    id: z.uuid(),
    expectedHash: z.string(),
    arguments: z.record(z.string(), z.unknown()),
  }),
]);
export async function POST(request: Request) {
  try {
    if (!trustedRequestOrigin(request, process.env.APP_URL))
      throw new AppError("Request origin is not allowed.", 403);
    const user = await requireViewer(true);
    bindModelScope(user);
    rateLimit("jobs:" + user.id, 60);
    if (!request.headers.get("content-type")?.startsWith("application/json"))
      throw new AppError("Send JSON.", 415);
    const body = command.parse(
      JSON.parse(await readWorkflowBody(request, 50000)),
    );
    const client = workerDatabase();
    if (await automationEnabled(await createClient(), user.orgId)) {
      const result = await jobCommand(user, body);
      if (result) return Response.json(result);
    }
    const store = new JobStore(client);
    if (body.action === "events") {
      const accounts = await jobConnections(user);
      const result = await getComposio().triggers.listTypes(
        { toolkits: [...new Set(accounts.map((a) => a.toolkit))], limit: 100 },
        { signal: AbortSignal.timeout(15000) },
      );
      return Response.json({
        events: result.items.flatMap((t) =>
          accounts
            .filter((a) => a.toolkit === t.toolkit.slug)
            .map((a) => ({
              slug: t.slug,
              name: t.name,
              description: t.description,
              accountId: a.accountId,
              app: a.name,
            })),
        ),
        hasMore: !!result.nextCursor,
      });
    }
    if (body.action === "scope") {
      await workspaceEntitlement(workerDatabase(), user);
      await requireSafeIntent(body.objective);
      if (
        employeeRequest(body.objective)?.operation ===
        "internal_employee_creation"
      )
        return Response.json({
          capabilities: [],
          message:
            "Internal employee creation uses workspace permissions and requires Review.",
        });
      rateLimit("job-scope:" + user.id, 8);
      const agents = await listAgents(await createClient(), user.orgId);
      if (
        !agents.some((a) => a.id === body.employeeId && a.status === "active")
      )
        throw new AppError("Choose an active employee.", 409);
      const accounts = (await jobConnections(user, body.employeeId)).filter(
        (a) => !["block", "read"].includes(a.mode),
      );
      const capabilities = await Promise.all(
        accounts.map(async (account) => ({
          ...account,
          tools: (
            await discoverAuthorizedTools(
              user,
              account.toolkit,
              body.employeeId,
              body.objective,
              AbortSignal.timeout(15000),
              account.accountId,
            )
          ).tools
            .filter((t) => routineAction(t.slug))
            .map((t) => ({
              slug: t.slug,
              name: t.name,
              description: t.description,
            })),
        })),
      );
      return Response.json({
        capabilities: capabilities.filter((c) => c.tools.length),
      });
    }
    if (body.action === "start") {
      const plan = await workspaceEntitlement(workerDatabase(), user);
      const input = body.input;
      if (plan.plan === "free" && input.timing === "event")
        throw new AppError(
          "App event triggers require a paid plan. Free includes daily scheduling.",
          402,
        );
      if (
        plan.plan === "free" &&
        input.timing === "interval" &&
        input.minutes < 1440
      )
        throw new AppError(
          "Free includes daily scheduling. Choose daily or a slower schedule, or upgrade.",
          402,
        );
      await requireSafeIntent(input.objective);
      rejectSecrets(input);
      const agents = await listAgents(await createClient(), user.orgId);
      if (
        !agents.some((a) => a.id === input.employeeId && a.status === "active")
      )
        throw new AppError("Choose an active employee.", 409);
      const internal =
        employeeRequest(input.objective)?.operation ===
        "internal_employee_creation";
      if (internal && (input.timing !== "once" || input.mode !== "review"))
        throw new AppError(
          "Use Review and Run once for named internal employee creation.",
          409,
        );
      const connected = internal
        ? [
            {
              toolkit: "agentos",
              accountId: user.orgId,
              name: "AgentOS",
              mode: "ask",
            },
          ]
        : await jobConnections(user, input.employeeId);
      const accounts = connected.filter(
        (a) =>
          a.mode !== "block" &&
          connected.filter((b) => b.toolkit === a.toolkit).length === 1,
      );
      if (!accounts.length)
        throw new AppError(
          "Connect an app this employee can access before starting. Each app needs one unambiguous active account.",
          409,
        );
      for (const scope of input.scopes) {
        if (
          scope.employeeId !== input.employeeId ||
          !accounts.some(
            (a) =>
              a.accountId === scope.accountId &&
              a.toolkit === scope.toolkit &&
              !["block", "read"].includes(a.mode),
          ) ||
          scope.tools.some((t) => !routineAction(t))
        )
          throw new AppError(
            "Autopilot scope exceeds the permitted employee, accounts or routine actions.",
            403,
          );
        const { tools: available } = await discoverAuthorizedTools(
          user,
          scope.toolkit,
          input.employeeId,
          input.objective,
          AbortSignal.timeout(15000),
          scope.accountId,
        );
        if (scope.tools.some((t) => !available.some((a) => a.slug === t)))
          throw new AppError(
            "An Autopilot tool is no longer available. Review the scope again.",
            409,
          );
      }
      if (input.timing === "event" && !process.env.COMPOSIO_WEBHOOK_SECRET)
        throw new AppError(
          "Event listening is not enabled on this deployment yet. The server administrator needs to configure Composio delivery once.",
          503,
        );
      const eventPlan =
        input.timing === "event"
          ? await planJobEvent(input, accounts, AbortSignal.timeout(60000))
          : undefined;
      const definition = jobDefinition(input, accounts);
      const schedule =
        input.timing === "daily" ||
        input.timing === "weekly" ||
        input.timing === "interval"
          ? scheduleSchema.parse({
              kind: input.timing,
              timezone: input.timezone,
              hour: input.hour,
              minute: input.minute,
              weekday: input.weekday,
              minutes: input.minutes,
            })
          : null;
      if (
        schedule &&
        accounts.length &&
        employeeRequest(input.objective)?.operation !==
          "internal_employee_creation"
      ) {
        const fingerprint = createHash("sha256")
          .update(
            canonical({
              input,
              accounts: [...definition.accounts].sort((a, b) =>
                a.accountId.localeCompare(b.accountId),
              ),
            }),
          )
          .digest("hex");
        const saved = await client
          .from("ai_jobs")
          .select("definition")
          .eq("organization_id", user.orgId)
          .eq("user_id", user.id)
          .eq("request_key", input.key)
          .maybeSingle();
        if (saved.error) throw stateError(saved.error);
        if (
          saved.data?.definition.creationFingerprint &&
          saved.data.definition.creationFingerprint !== fingerprint
        )
          throw new AppError("This request key belongs to another job.", 409);
        const compiled =
          saved.data?.definition ||
          (await proposeWorkflow(
            input.objective,
            input.employeeId,
            accounts.map((a) => a.toolkit),
            AbortSignal.timeout(45000),
            undefined,
            user,
          ));
        if (!saved.data || saved.data.definition.creationFingerprint)
          Object.assign(definition, {
            creationFingerprint: fingerprint,
            steps: compiled.steps,
            execution: compiled.execution,
            completionCriteria: compiled.completionCriteria,
            trigger: "scheduled",
            schedule,
          });
      }
      let job = await store.create(user, input, definition, {
        schedule,
        next_at: schedule
          ? new Date(nextSchedule(schedule, Date.now())).toISOString()
          : null,
        status: input.timing === "event" ? "paused" : "queued",
        model_calls: eventPlan?.modelCalls || 0,
      });
      if (
        eventPlan &&
        !job.event_instance &&
        job.status === "blocked" &&
        /event source is already reserved/.test(job.error || "")
      ) {
        const reset = await client
          .from("ai_jobs")
          .update({ status: "paused", error: null })
          .eq("id", job.id)
          .eq("organization_id", user.orgId)
          .eq("user_id", user.id)
          .eq("status", "blocked")
          .is("event_instance", null)
          .select("*")
          .maybeSingle();
        if (reset.error) throw stateError(reset.error);
        if (reset.data) job = reset.data;
      }
      if (eventPlan && !job.event_instance) {
        if (job.status !== "paused")
          throw new AppError(
            "This event setup needs a fresh Start request. Its saved execution has been retained.",
            409,
          );
        let remoteStarted = false;
        try {
          const { account, type, config } = eventPlan;
          const legacy = workflowStore()
            .database.prepare(
              "SELECT 1 FROM wf_triggers WHERE account_id=? AND slug=?",
            )
            .get(account.accountId, type.slug);
          if (legacy)
            throw new AppError(
              "This event source already belongs to an existing workflow. Manage it in Advanced.",
              409,
            );
          await releaseCancelledSource(
            client,
            user,
            account.accountId,
            type.slug,
          );
          const { error: reservationError } = await client
            .from("ai_job_trigger_sources")
            .insert({
              account_id: account.accountId,
              slug: type.slug,
              job_id: job.id,
            });
          if (reservationError)
            throw new AppError(
              "This event source is already reserved. Use its existing job.",
              409,
            );
          remoteStarted = true;
          const trigger = await registerTrigger(
            runtimeMemberDb(user.id),
            user.orgId,
            "legacy",
            account.accountId,
            type.slug,
            () =>
              getComposio()
                .getClient()
                .withOptions({ maxRetries: 0 })
                .triggerInstances.upsert(
                  type.slug,
                  {
                    connected_account_id: account.accountId,
                    user_id: composioUserId(user),
                    trigger_config: config ?? {},
                  },
                  { signal: AbortSignal.timeout(15000) },
                )
                .then((r) => ({ triggerId: r.trigger_id })),
            (r) => !!r.triggerId,
          );
          const { data: activated, error } = await client
            .from("ai_jobs")
            .update({
              event_instance: trigger.triggerId,
              event_account: account.accountId,
              status: "watching",
              error: null,
            })
            .eq("id", job.id)
            .eq("organization_id", user.orgId)
            .eq("user_id", user.id)
            .eq("status", "paused")
            .select("id");
          if (error) throw stateError(error);
          if (!activated?.length) {
            // Retain registration identity without reviving a concurrently cancelled job.
            const { error: receiptError } = await client
              .from("ai_jobs")
              .update({
                event_instance: trigger.triggerId,
                event_account: account.accountId,
              })
              .eq("id", job.id)
              .eq("organization_id", user.orgId)
              .eq("user_id", user.id);
            if (receiptError) throw stateError(receiptError);
          }
        } catch (error) {
          if (!remoteStarted)
            await client
              .from("ai_job_trigger_sources")
              .delete()
              .eq("job_id", job.id);
          // Keep the reservation when remote registration may have succeeded; do not silently replace it.
          await client
            .from("ai_jobs")
            .update({
              status: "blocked",
              error:
                error instanceof AppError
                  ? error.message
                  : "Event registration could not be confirmed. Inspect the provider before registering again.",
            })
            .eq("id", job.id)
            .eq("status", "paused");
          throw error;
        }
      }
      return Response.json({ job: await store.get(user, job.id) });
    }
    const job = await store.get(user, body.id);
    if (body.action === "approval-preview" || body.action === "approve-job") {
      await requireSafeIntent(job.objective);
      if (body.expectedHash !== job.state.pendingHash)
        throw new AppError(
          "The proposed action changed. Review it again.",
          409,
        );
      const preview = buildJobApproval(job, await store.history(job));
      await workflowServices(client).authorize(
        user,
        job.state.planned!,
        job.state.pending!,
        AbortSignal.timeout(20000),
        job.definition,
        employeeRequest(job.objective) ? undefined : { jobScoped: true },
      );
      const tool = await getComposio().tools.getRawComposioToolBySlug(
        job.state.pending!.tool,
        undefined,
        { signal: AbortSignal.timeout(15000) },
      );
      if (tool.version !== job.state.pending!.version)
        throw new AppError(
          "The operation version changed. Prepare a fresh review.",
          409,
        );
      for (const action of preview.manifest.actions) {
        validateToolArguments(tool.inputParameters, action.args);
        enforcePolicy(actionPolicy(action.tool, action.args, true));
      }
      if (
        !employeeRequest(job.objective) ||
        preview.manifest.source === "prepared_operations"
      )
        await requireSafeIntent(
          JSON.stringify({
            objective: job.objective,
            plannedOperations: preview.manifest.actions,
          }),
        );
      if (body.action === "approval-preview") return Response.json(preview);
      if (body.manifestHash !== preview.manifestHash)
        throw new AppError(
          "The job approval contents changed. Review the remaining records again.",
          409,
        );
      const { data, error } = await client.rpc("ai_job_approve_scope", {
        p_id: job.id,
        p_actor: user.id,
        p_org: user.orgId,
        p_expected_hash: body.expectedHash,
        p_scope: preview.manifest,
        p_manifest_hash: preview.manifestHash,
      });
      if (error && ["PGRST202", "42883"].includes(error.code || ""))
        throw new AppError(
          "Job-scoped approval is not configured yet. Apply the job approval migration; individual approval remains available.",
          503,
        );
      if (error) throw stateError(error);
      return Response.json({ job: data });
    }

    if (["resume", "retry", "approve", "edit"].includes(body.action))
      await requireSafeIntent(job.objective);
    if (
      (body.action === "retry" || body.action === "resume") &&
      job.definition.trigger === "event" &&
      !job.event_instance
    )
      throw new AppError(
        "This listener was not registered. Start a new event job after resolving its setup issue; retrying must not run a historical backfill.",
        409,
      );
    if (body.action === "delete") {
      await releaseCancelledJobSources(client, user, job.id);
      await store.archive(user, job.id);
      return Response.json({ deleted: job.id });
    }
    if (body.action === "edit") {
      const pending = job.state.pending;
      if (!pending) throw new AppError("No prepared action to edit.", 409);
      rejectSecrets(body.arguments);
      const action = { ...pending, args: body.arguments };
      if (action.batch) {
        const records = body.arguments[action.batch.contract.itemsField];
        if (!Array.isArray(records) || !records.length)
          throw new AppError(
            "An exact batch must contain explicit records.",
            409,
          );
        action.batch = {
          ...action.batch,
          itemCount: records.length,
          jobVersion: (job.job_version ?? 1) + 1,
        };
      }
      bindSources(job, action, await store.history(job));
      const step = job.state.planned!;
      await workflowServices(client).authorize(
        user,
        step,
        action,
        AbortSignal.timeout(20000),
        job.definition,
      );
      return Response.json({
        job: await store.mutate(job, "edit", {
          actor: user.id,
          organization: user.orgId,
          expectedHash: body.expectedHash,
          arguments: body.arguments,
          ...(action.batch ? { batch: action.batch } : {}),
          newHash: hash(action),
        }),
      });
    }
    // Campaign pause/cancel follows source-job state transactionally in Postgres.
    const updated = await store.mutate(job, body.action, {
      actor: user.id,
      organization: user.orgId,
      expectedHash: body.expectedHash,
    });
    if (body.action === "cancel")
      await releaseCancelledJobSources(client, user, updated.id);
    return Response.json({ job: updated });
  } catch (error) {
    return failure(error);
  }
}
