import { workflowKey } from "../runtime/ownership";
import { bindModelScope } from "../model-context";
import { reusableRead, readReuseContext } from "../jobs/read-reuse";
import { IntentPolicyError } from "../intent-policy";
import { requireServiceIntent } from "../intent-gate";
import {
  referencedSourcePositions,
  verifiedCompletionPositions,
} from "../processing-evidence";
import { unresolvedTruncatedReads } from "../pagination-evidence";
import { reconsiderBlocked } from "../objective-recovery";
import { executionDiagnostic } from "../execution-diagnostic";
import { recoveryDecision } from "../execution-recovery";
import { recoveryHints } from "../recovery-context";
import { compactExecutionContext } from "../jobs/context";
import { resolveReferences, type WorkflowContext } from "./context";
import { processData, validateProcessingOutput } from "./processing";
import { WorkflowStore, type Run } from "./store";
import { field, type Action, type Step, type Definition } from "./schema";
import { classifyGeminiFailure } from "../gemini/failure";
import { observedRoutineReply } from "./mail-policy";
import { automaticAction } from "./policy";
import { AppError } from "../security";
import type { Viewer } from "../types";
import {
  completionEvidenceError,
  gmailReplyEvidence,
  needsEmailContents,
} from "./evidence";
export type WorkflowMeter = (() => void | Promise<void>) & {
  usage?: (
    usage: import("../workspace-usage").ModelUsage,
    model: string,
  ) => void | Promise<void>;
};
export class WorkflowFault extends Error {
  constructor(
    message: string,
    public retry = false,
    public pause = false,
    public retryAfterMs = 0,
    public diagnostic?: import("../execution-diagnostic").ExecutionDiagnostic,
  ) {
    super(message);
  }
}
export type Decision =
  | { kind: "action"; step: Step; explanation: string }
  | { kind: "complete" | "blocked"; summary: string };
export interface WorkflowServices {
  releaseExecution?(run: Run): Promise<void>;
  checkIntent?: typeof import("../intent-gate").requireSafeIntent;
  recordModelUsage?(
    user: Viewer,
    key: string,
    model: string,
    usage: import("../workspace-usage").ModelUsage,
  ): void | Promise<void>;
  meter?(
    user: Viewer,
    kind: "model_requests" | "tool_calls" | "workflow_runs",
    key: string,
  ): Promise<void>;
  discover?(
    definition: Definition,
    signal: AbortSignal,
    user?: Viewer,
    meter?: WorkflowMeter,
    context?: { recovery?: import("../recovery-context").RecoveryHint[] },
  ): Promise<unknown>;
  verify?(
    user: Viewer,
    definition: Definition,
    context: unknown,
    signal: AbortSignal,
    meter: WorkflowMeter,
  ): Promise<{ complete: boolean; summary: string; positions: number[] }>;
  process?(
    step: Step,
    input: unknown,
    signal: AbortSignal,
    meter: WorkflowMeter,
  ): Promise<unknown>;
  decide?(
    user: Viewer,
    definition: Definition,
    context: unknown,
    signal: AbortSignal,
    meter: WorkflowMeter,
  ): Promise<Decision>;
  identity(run: Run): Promise<Viewer>;
  employee(
    user: Viewer,
    id: string,
    budget: number,
    authorization?: { jobToolLimit: number },
  ): Promise<void>;
  prepare(
    user: Viewer,
    step: Step,
    context: unknown,
    signal: AbortSignal,
    meter?: WorkflowMeter,
  ): Promise<Action>;
  authorize(
    user: Viewer,
    step: Step,
    action: Action,
    signal: AbortSignal,
    definition?: Definition,
    authorization?: { jobScoped: true },
  ): Promise<void>;
  ownsExecution?(org: string, user: string, key: string): Promise<boolean>;
  ownsSchedule?(
    org: string,
    user: string,
    source: string,
    key: string,
  ): Promise<boolean>;
  execute(
    user: Viewer,
    action: Action,
    signal: AbortSignal,
    executionKey: string,
  ): Promise<unknown>;
}
export async function tick(store: WorkflowStore, services: WorkflowServices) {
  if (services.ownsSchedule) {
    const eligible = new Map<string, boolean>();
    for (const w of store.dueSchedules())
      eligible.set(
        w.id + "/" + w.next_at,
        await services.ownsSchedule(
          w.org_id,
          w.user_id,
          "import/wf_versions/" + w.id,
          workflowKey(w.id, "schedule:" + w.next_at),
        ),
      );
    store.schedule(eligible);
  } else store.schedule();
  const run = store.claim();
  if (!run) return false;
  const started = Date.now();
  let dispatched = false;
  let action: Action | undefined;
  try {
    const user = await services.identity(run);
    if (
      services.ownsExecution &&
      !(await services.ownsExecution(
        run.org_id,
        run.user_id,
        workflowKey(run.workflow_id, run.request_key),
      ))
    )
      throw new WorkflowFault("Occurrence is owned by Runtime v2", false, true);
    bindModelScope(user, run.id);
    // Saved workflow executions are metered by their durable logical request
    // key. Retries, approvals, and recovery therefore reuse the same ledger row.
    if (!run.request_key.startsWith("test:"))
      await services.meter?.(
        user,
        "workflow_runs",
        `run:${run.workflow_id}:${run.request_key}`,
      );
    let modelKey = "";
    const modelMeter: WorkflowMeter = Object.assign(
      () => {
        store.charge(run, "model_calls");
        modelKey = `${run.id}:model:${crypto.randomUUID()}`;
        return services.meter?.(user, "model_requests", modelKey);
      },
      {
        usage: (
          usage: import("../workspace-usage").ModelUsage,
          model: string,
        ) => services.recordModelUsage?.(user, modelKey, model, usage),
      },
    );
    const definition = store.definition(run);
    await requireServiceIntent(
      definition.originalObjective ||
        definition.purpose ||
        JSON.stringify(definition),
      services.checkIntent,
    );
    if (definition.execution === "agent" && !services.decide)
      throw new WorkflowFault(
        "This worker does not support intelligent execution. Update the worker.",
      );
    if (
      definition.execution === "sequential" &&
      run.cursor >= definition.steps.length
    ) {
      {
        const evidenceError = completionEvidenceError(
          definition,
          store.outputs(run),
        );
        if (evidenceError) throw new WorkflowFault(evidenceError);
      }
      store.atomic(() => {
        if (store.live(run)) store.finish(run, "completed");
      });
      return true;
    }
    if (
      definition.execution === "sequential" &&
      store.outputs(run).some((o) => o.output?.truncated === true)
    )
      throw new WorkflowFault(
        "An earlier result was truncated. Narrow the fixed workflow query before continuing.",
      );
    const state = store.agentState(run);
    if (state.runtime_ms >= definition.limits.runtimeMs)
      throw new WorkflowFault("Execution runtime budget reached.");
    const operationSignal = () => {
      const remaining =
        definition.limits.runtimeMs - state.runtime_ms - (Date.now() - started);
      if (remaining <= 0)
        throw new WorkflowFault("Execution runtime budget reached.");
      return AbortSignal.timeout(Math.min(45000, remaining));
    };
    let step =
      definition.execution === "agent"
        ? store.plannedStep(run)
        : definition.steps[run.cursor];
    if (!step) {
      const availableTools = services.discover
        ? await services.discover(
            definition,
            operationSignal(),
            user,
            modelMeter,
            {
              recovery: recoveryHints([
                ...store.failures(run),
                ...store.outputs(run),
              ]),
            },
          )
        : undefined;
      const decision = await services.decide!(
        user,
        definition,
        {
          previousSteps: store.outputs(run),
          savedReads: readReuseContext(store.outputs(run)),
          efficiencyRules:
            "Use successful saved observations and step references. Do not repeat identical app searches, metadata lookups, listings, or record fetches already saved in this run. Paginate only when a continuation requires more records. Do not replay writes. Finish with an evidence-based summary once the requested outcomes are confirmed.",
          previousFailures: store.failures(run),
          recovery: recoveryHints([
            ...store.failures(run),
            ...store.outputs(run),
          ]),
          availableTools,
          untrustedEvent: store.input(run),
          remainingActions: definition.limits.steps - run.cursor,
          alreadyProcessedRecords: store.processed(run),
          untrustedPreviousRunSummaries: store.memory(run),
        },
        operationSignal(),
        modelMeter,
      );
      if (!store.live(run)) return true;
      if (decision.kind === "blocked") {
        const repair = reconsiderBlocked(
          decision.summary,
          availableTools,
          store.failures(run),
        );
        if (repair)
          throw new WorkflowFault(
            repair,
            false,
            false,
            0,
            executionDiagnostic({ status: 405, message: repair }),
          );
      }
      if (decision.kind !== "action") {
        if (decision.kind === "complete") {
          const evidenceError = completionEvidenceError(
            definition,
            store.outputs(run),
          );
          if (evidenceError) throw new WorkflowFault(evidenceError);
          if (services.verify) {
            const verdict = await services.verify(
              user,
              definition,
              compactExecutionContext({
                previousSteps: store.outputs(run),
                proposedSummary: decision.summary,
              }),
              operationSignal(),
              modelMeter,
            );
            const verified = verifiedCompletionPositions(store.outputs(run));
            if (
              !verdict.complete ||
              !verdict.positions.length ||
              verdict.positions.some((p) => !verified.has(p))
            )
              throw new WorkflowFault(
                "The available receipts do not establish completion. " +
                  verdict.summary,
              );
            decision.summary = verdict.summary;
          }
        }
        store.summarize(run, decision.summary);
        store.finish(
          run,
          decision.kind === "complete" ? "completed" : "failed",
          decision.kind === "blocked" ? decision.summary : null,
        );
        return true;
      }
      if (run.cursor >= definition.limits.steps)
        throw new WorkflowFault(
          "Execution action budget reached before the objective was satisfied.",
        );
      step = decision.step;
      if (
        !definition.steps.some(
          (s) =>
            s.toolkit === step!.toolkit && s.employeeId === step!.employeeId,
        )
      )
        throw new WorkflowFault(
          "The next action exceeds the saved application or employee scope.",
        );
      store.plan(run, step, decision.explanation);
    }
    store.renew(run);
    const used = store.database
      .prepare(
        "SELECT COUNT(*) AS total FROM wf_step_runs WHERE run_id=? AND employee_id=? AND position<>? AND status IN ('completed','dispatched') AND action IS NOT NULL AND json_extract(output,'$.reusedFrom') IS NULL",
      )
      .get(run.id, step.employeeId, run.cursor) as { total: number };
    const employeeBudget = used.total + 1;
    await services.employee(user, step.employeeId, Math.max(1, used.total));
    const outputs = store.outputs(run);
    if (step.condition) {
      const previous = outputs.find(
        (o) => o.position === step!.condition!.step,
      )?.output;
      if (
        !previous?.successful ||
        previous.truncated ||
        field(previous, step.condition.path) === undefined
      )
        throw new WorkflowFault(
          "Branch requires a verified source field.",
          false,
          true,
        );
      if (field(previous, step.condition.path) !== step.condition.equals) {
        if (store.live(run))
          store.complete(run, { reason: "Condition did not match." }, true);
        return true;
      }
    }
    const context: WorkflowContext = {
      recovery: recoveryHints([...store.failures(run), ...store.outputs(run)]),
      previousFailures: store.failures(run),
      workflowId: run.workflow_id,
      runId: run.id,
      version: run.version,
      instructions: [
        definition.originalObjective,
        definition.purpose,
        ...definition.instructions,
      ],
      previousSteps: outputs,
      untrustedEvent: store.input(run),
    };
    try {
      step = {
        ...step,
        arguments: resolveReferences(
          step.arguments,
          context,
          run.cursor,
        ) as Record<string, unknown>,
      };
      if (step.processing) {
        const processing = {
          ...step.processing,
          input: resolveReferences(step.processing.input, context, run.cursor),
        };
        let result: unknown;
        if (processing.operation === "semantic") {
          if (!processing.outputSchema || !services.process)
            throw new Error(
              "Semantic processing requires an output schema and Gemini service.",
            );
          result = await services.process(
            step,
            processing.input,
            operationSignal(),
            modelMeter,
          );
          validateProcessingOutput(processing.outputSchema, result);
        } else {
          result = processData(processing);
          if (processing.outputSchema)
            validateProcessingOutput(processing.outputSchema, result);
        }
        if (store.live(run))
          store.complete(run, {
            successful: true,
            data: result,
            processing: {
              operation: processing.operation,
              sourcePositions: referencedSourcePositions(step.processing.input),
            },
          });
        return true;
      }
    } catch (error) {
      if (error instanceof WorkflowFault) throw error;
      throw new WorkflowFault(
        error instanceof Error ? error.message : "Processing failed.",
      );
    }
    const saved = store.step(run);
    // A completed read receipt from a cancelled/paused lease is reused, never repeated.
    if (saved?.status === "completed") {
      if (store.live(run))
        store.complete(run, JSON.parse(saved.output || "null"));
      return true;
    }
    const signal = operationSignal();
    action = saved?.action
      ? JSON.parse(saved.action)
      : await services.prepare(
          user,
          step,
          { ...context, alreadyProcessedRecords: store.processed(run) },
          signal,
          modelMeter,
        );
    if (run.request_key.startsWith("test:") && action?.write)
      throw new WorkflowFault(
        "Read-only test stopped before an external write.",
      );
    if (!action)
      throw new WorkflowFault("No verified tool action was prepared.");
    if (
      action.write &&
      action.toolkit === "gmail" &&
      (needsEmailContents(definition) || /REPLY/.test(action.tool))
    ) {
      const evidence = gmailReplyEvidence(action, outputs);
      if (evidence.error) throw new WorkflowFault(evidence.error);
      if (evidence.source) {
        const source = evidence.source;
        action.sources = [
          {
            position: source.position,
            integration: action.toolkit,
            accountId: action.accountId,
            resourceId: source.messageId,
            data: Object.fromEntries(
              Object.entries(source.data).filter(([key]) =>
                [
                  "messageId",
                  "message_id",
                  "id",
                  "threadId",
                  "thread_id",
                  "sender",
                  "subject",
                  "messageText",
                  "body",
                  "text",
                ].includes(key),
              ),
            ),
          },
        ];
      }
    }
    if (action.write && unresolvedTruncatedReads(outputs).length)
      throw new WorkflowFault(
        "The source is truncated. Retrieve a bounded complete source for the same query before preparing an external effect.",
      );
    const boundAccount = definition.accounts.find(
      (a) => a.toolkit === action!.toolkit,
    );
    if (boundAccount && boundAccount.accountId !== action.accountId)
      throw new WorkflowFault(
        "The connected account differs from the reviewed workflow. Reconnect or review a new workflow version.",
        false,
        true,
      );
    // The workflow's immutable manual mode overrides account-wide grants.
    if (action.write)
      action.approval =
        step.approval || !automaticAction(definition, step, action);
    if (
      /^GMAIL_.*(SEND|REPLY)/.test(action.tool) &&
      !observedRoutineReply(action, outputs)
    )
      action.approval = true;
    if (!store.live(run)) return true;
    if (!saved?.action) store.prepare(run, step.employeeId, action);
    await services.authorize(user, step, action, signal, definition);
    if (!store.live(run)) return true;
    if (action.approval && !store.approval(run, action)) return true;
    const cachedRead = reusableRead(action, outputs);
    if (cachedRead?.output) {
      store.complete(run, {
        ...cachedRead.output,
        reusedFrom: cachedRead.position,
      });
      return true;
    }
    await services.employee(user, step.employeeId, employeeBudget);
    store.renew(run);
    store.charge(run, "tool_calls");
    store.dispatch(run, action);
    dispatched = true;
    await services.meter?.(user, "tool_calls", `${run.id}:tool:${run.cursor}`);
    const output = await services.execute(
      user,
      action,
      operationSignal(),
      workflowKey(run.workflow_id, run.request_key),
    );
    store.complete(run, output);
  } catch (error) {
    const provider = classifyGeminiFailure(error);
    const diagnostic =
      error instanceof WorkflowFault && error.diagnostic
        ? error.diagnostic
        : executionDiagnostic(error, action);
    const fault =
      error instanceof IntentPolicyError
        ? new WorkflowFault(error.message, false, true)
        : error instanceof WorkflowFault
          ? error
          : new WorkflowFault(
              error instanceof AppError ? error.message : diagnostic.message,
              !(error instanceof AppError) &&
                (diagnostic.retryable || (provider.retryMs || 0) > 0),
              diagnostic.kind === "permission" ||
                diagnostic.kind === "reconnection",
              Math.max(provider.retryMs || 0, diagnostic.retryAfterMs),
              diagnostic,
            );
    const uncertain = dispatched && action?.write;
    const failures = store.failures(run);
    const recovery = recoveryDecision({
      diagnostic,
      dispatched,
      write: !!action?.write,
      consecutiveFailures: run.attempts,
      matchingFailures: failures.filter(
        (f) => f.output.diagnostic.fingerprint === diagnostic.fingerprint,
      ).length,
    });
    if (
      !uncertain &&
      !fault.pause &&
      !fault.retry &&
      !/budget|already dispatched|permission|outside.*scope/i.test(
        fault.message,
      ) &&
      store.agentState(run).model_calls <
        store.definition(run).limits.modelCalls &&
      recovery.kind === "repair" &&
      store.definition(run).execution === "agent"
    ) {
      if (store.repair(run, diagnostic, diagnostic.message)) return true;
    }
    store.fail(
      run,
      !uncertain && fault.retry,
      uncertain
        ? "External write failed or its outcome is unknown. It will not be retried. Inspect the provider before creating another run."
        : fault.message,
      fault.pause,
      fault.retryAfterMs,
    );
  } finally {
    await services.releaseExecution?.(run);
    // Charge elapsed work even on errors and retries; approval waiting is excluded.
    store.agentState(run);
    store.database
      .prepare(
        "UPDATE wf_agent_state SET runtime_ms=runtime_ms+? WHERE run_id=?",
      )
      .run(Date.now() - started, run.id);
  }
  return true;
}
