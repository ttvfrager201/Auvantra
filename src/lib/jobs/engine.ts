import { jobKey } from "../runtime/ownership";
import { bindModelScope } from "../model-context";
import { reusableRead, readReuseContext } from "./read-reuse";
import { operationLabel } from "./approval-rules";
import { sameOperation } from "./scoped-approval";
import {
  employeeRequest,
  mondayEmployeeClarification,
} from "../employee-intent";
import {
  IntentPolicyError,
  deterministicIntent,
  enforcePolicy,
} from "../intent-policy";
import { requireServiceIntent } from "../intent-gate";
import {
  referencedSourcePositions,
  verifiedCompletionPositions,
} from "../processing-evidence";
import { unresolvedTruncatedReads } from "../pagination-evidence";
import { reconsiderBlocked } from "../objective-recovery";
import { recoveryHints } from "../recovery-context";
import {
  bulkMailSend,
  bulkCampaignBlockedMessage,
} from "../mail-capability-policy";
import { recoveryDecision } from "../execution-recovery";
import { executionDiagnostic } from "../execution-diagnostic";
import { objectiveEvidenceError } from "../objective-evidence";
import {
  campaignReadStep,
  campaignReviewAction,
  campaignReviewTool,
} from "./campaign-plan";
import {
  needsSheetValues,
  isSheetValueReader,
  sheetRetrievalRules,
  type CapabilityTool,
} from "../retrieval-capabilities";
import {
  verifiedSheetPages,
  campaignFromObservations,
} from "../sheet-evidence";
import { leadCampaignObjective } from "../lead-preview";
import {
  prerequisite,
  verifiedSource,
  validateSourceReply,
  normalizeGmailRead,
  gradeFrom,
} from "./gmail-source";
import { z } from "zod";
import {
  WorkflowFault,
  type WorkflowServices,
  type WorkflowMeter,
} from "../workflows/engine";
import { type Run, hash, dispatchHash, canonical } from "../workflows/store";
import { field } from "../workflows/schema";
import { resolveReferences, type WorkflowContext } from "../workflows/context";
import { processData, validateProcessingOutput } from "../workflows/processing";
import {
  completionEvidenceError,
  needsEmailContents,
} from "../workflows/evidence";
import { observedRoutineReply, mailRecord } from "../workflows/mail-policy";
import { automaticAction } from "../workflows/policy";
import { AppError } from "../security";
import { compactHistory } from "./context";
import type { Job, JobRepository, JobStep } from "./schema";
import type { Action } from "../workflows/schema";

export function bindSources(job: Job, action: Action, history: JobStep[]) {
  const bound = job.definition.accounts.find(
    (a) => a.toolkit === action.toolkit,
  );
  if (!bound || bound.accountId !== action.accountId)
    throw new WorkflowFault(
      "This action uses an account outside the job's authorized connections.",
      false,
      true,
    );
  if (
    action.write &&
    action.toolkit === "gmail" &&
    (needsEmailContents(job.definition) || /REPLY/.test(action.tool))
  ) {
    const evidence = verifiedSource(job, action, history);
    if (evidence.error) throw new WorkflowFault(evidence.error, false, true);
    if (
      /^GMAIL_.*(SEND|REPLY)/.test(action.tool) &&
      ![
        action.args.to,
        action.args.recipient_email,
        action.args.recipient,
      ].some((v) => typeof v === "string" && v.trim())
    )
      throw new WorkflowFault(
        "The proposed reply is missing an explicit recipient. Prepare the tool's recipient parameter using the verified source sender before requesting approval.",
      );
    if (evidence.source) {
      const source = evidence.source;
      validateSourceReply(job, action, source.data);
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
  return action;
}
function identityRun(job: Job): Run {
  return {
    id: job.id,
    workflow_id: job.id,
    version: 1,
    org_id: job.organization_id,
    user_id: job.user_id,
    employee_id: job.employee_id,
    request_key: job.id,
    status: job.status,
    cursor: job.cursor,
    attempts: job.attempts,
    lease_token: job.lease_token!,
    created_at: Date.parse(job.created_at),
  };
}
/** One bounded operation per lease; every decision, preparation and receipt is durable. */
export async function tickJob(
  store: JobRepository,
  services: WorkflowServices,
) {
  let job = await store.claim();
  if (!job) return false;
  const started = Date.now();
  let dispatched = false;
  let action: Action | undefined;
  const elapsed = () => Date.now() - started;
  const mutate = async (
    operation: string,
    payload: Record<string, unknown> = {},
  ) => {
    job = await store.mutate(job!, operation, payload);
    return job;
  };
  let actor: import("../types").Viewer | undefined;
  const meter: WorkflowMeter = async () => {
    await mutate("charge", { kind: "model" });
    if (actor)
      await services.meter?.(
        actor,
        "model_requests",
        `${job!.id}:model:${job!.model_calls}`,
      );
  };
  meter.usage = (usage, model) =>
    actor
      ? services.recordModelUsage?.(
          actor,
          `${job!.id}:model:${job!.model_calls}`,
          model,
          usage,
        )
      : undefined;
  try {
    const user = await services.identity(identityRun(job));
    actor = user;
    if (
      services.ownsExecution &&
      !(await services.ownsExecution(user.orgId, user.id, jobKey(job)))
    )
      throw new WorkflowFault("Occurrence belongs to Runtime v2", false, true);
    bindModelScope(user, job.id);
    const approvalScope = (await store.approvalScope?.(job)) || null;
    const grant =
      approvalScope?.status === "active" &&
      approvalScope.job_version === (job.job_version ?? 1) &&
      approvalScope.scope.jobId === job.id &&
      approvalScope.scope.organizationId === job.organization_id &&
      approvalScope.scope.userId === job.user_id &&
      approvalScope.scope.objective === job.objective &&
      canonical(approvalScope.scope.definition) === canonical(job.definition) &&
      Date.parse(approvalScope.scope.expiresAt) > Date.now()
        ? approvalScope
        : null;
    if (grant) {
      const fixed = deterministicIntent(job.objective);
      if (fixed) enforcePolicy(fixed);
    } else await requireServiceIntent(job.objective, services.checkIntent);
    const definition =
      grant || job.approved_limits
        ? {
            ...job.definition,
            limits: {
              ...job.definition.limits,
              ...(job.approved_limits || {}),
              ...(grant?.scope.limits || {}),
            },
          }
        : job.definition;
    const employeeAuthorization =
      grant || job.approved_limits?.toolCalls
        ? {
            jobToolLimit:
              grant?.scope.limits.toolCalls || job.approved_limits!.toolCalls!,
          }
        : undefined;
    // The step allowance bounds actions, not the final evidence/coverage check.
    // A job that used its last allowed step must still be able to finish.
    const requireStepBudget = () => {
      if (job!.cursor >= definition.limits.steps)
        throw new WorkflowFault(
          "Job step budget reached. Saved results are retained; increase the budget to perform more actions.",
          false,
          true,
        );
    };
    if (job.runtime_ms >= definition.limits.runtimeMs)
      throw new WorkflowFault(
        "Job budget reached. Review the results and increase the budget before retrying.",
        false,
        true,
      );
    const signal = AbortSignal.timeout(
      Math.max(
        1,
        Math.min(45000, definition.limits.runtimeMs - job.runtime_ms),
      ),
    );

    await services.employee(
      user,
      job.employee_id,
      Math.max(1, job.tool_calls),
      employeeAuthorization,
    );
    const history = await store.history(job);
    const outputs = history.filter((s) => s.status === "completed");
    const resourceQuestion = mondayEmployeeClarification(job.objective);
    if (resourceQuestion && !job.state.pending && !grant) {
      await mutate("finish", {
        status: "blocked",
        outcome: outputs.some(
          (s) => s.action?.write && s.output?.successful === true,
        )
          ? "partially_completed"
          : "blocked",
        error: resourceQuestion,
        message: resourceQuestion,
        elapsed: elapsed(),
      });
      return true;
    }

    // A deferred transient read already has exact arguments. Reuse its durable
    // preparation instead of spending another discover/decide/prepare cycle.
    const lastFailure = history.at(-1);
    const retryDiagnostic = (
      lastFailure?.output as
        | { diagnostic?: import("../execution-diagnostic").ExecutionDiagnostic }
        | undefined
    )?.diagnostic;
    if (
      !job.state.planned &&
      lastFailure?.status === "failed" &&
      lastFailure.step &&
      lastFailure.action &&
      lastFailure.action.write === false &&
      retryDiagnostic?.retryable &&
      history.filter(
        (s) =>
          s.status === "failed" &&
          s.action &&
          dispatchHash(s.action as Action) ===
            dispatchHash(lastFailure.action as Action),
      ).length < 3
    ) {
      await mutate("plan", {
        step: lastFailure.step,
        message: "Resuming a safe read after the provider cooldown.",
      });
      await mutate("prepare", {
        action: lastFailure.action,
        hash: hash(lastFailure.action as Action),
      });
    }

    if (outputs.some((s) => s.position === job!.cursor)) {
      await mutate("advance", {
        elapsed: elapsed(),
        message:
          "Resumed from the saved receipt without repeating the tool action.",
      });
      return true;
    }
    const campaign = leadCampaignObjective(job.objective)
      ? campaignFromObservations(history)
      : undefined;
    if (campaign?.complete) {
      const source = verifiedSheetPages(history).find(
        (r) => r.spreadsheetId === campaign.spreadsheetId,
      );
      const account = definition.accounts.find(
        (a) =>
          a.toolkit === "googlesheets" && a.accountId === source?.accountId,
      );
      if (!account)
        throw new WorkflowFault(
          "Campaign source account is outside the authorized job.",
          false,
          true,
        );
      const review = campaignReviewAction(campaign, account.accountId);
      if (
        job.state.pending?.tool === campaignReviewTool &&
        job.state.approvedHash === hash(job.state.pending)
      ) {
        if (hash(job.state.pending) !== hash(review))
          throw new WorkflowFault(
            "Campaign source changed. Review the exact updated preview again.",
            false,
            true,
          );
        await mutate("finish", {
          status: "blocked",
          elapsed: elapsed(),
          error: bulkCampaignBlockedMessage,
          message:
            "Exact campaign preview confirmed. Bulk campaign sending is blocked for now. No emails sent.",
        });
        return true;
      }
      requireStepBudget();
      await mutate("plan", {
        step: {
          name: "Review complete campaign preview",
          employeeId: job.employee_id,
          toolkit: review.toolkit,
          tool: campaignReviewTool,
          instruction:
            "Review the exact recipient-by-recipient campaign preview. Confirming this preview does not send emails.",
          arguments: {},
          approval: true,
        },
      });
      await mutate("prepare", { action: review, hash: hash(review) });
      await mutate("review", {
        elapsed: elapsed(),
        message: `Campaign preview ready: ${campaign.counts.valid} recipients, ${campaign.counts.excluded} excluded. Review every recipient, subject and body below. Confirming the preview does not send emails.`,
      });
      return true;
    }
    const context: WorkflowContext = {
      executionKind: "ai_job",
      recovery: recoveryHints(history),
      previousFailures: compactHistory(
        history.filter((s) => s.status === "failed"),
        6000,
      ),
      workflowId: job.id,
      runId: job.id,
      version: job.job_version ?? 1,
      instructions: [job.objective, ...definition.instructions],
      previousSteps: outputs.map((s) => ({
        position: s.position,
        action: s.action,
        output: s.output,
      })),
      untrustedEvent: job.input,
    };
    let step = job.state.planned;
    let scopedAction: Action | undefined;
    if (grant) {
      const next = grant.scope.actions.find((a) =>
        grant.consumed_operations
          ? !grant.consumed_operations.some((used) => sameOperation(used, a))
          : !grant.consumed_keys.includes(operationLabel(a)),
      );
      if (!next) {
        const confirmed = grant.scope.actions.every((a) =>
          history.some(
            (s) =>
              s.status === "completed" &&
              s.output?.successful === true &&
              s.action &&
              sameOperation(s.action as Action, a),
          ),
        );
        if (confirmed && !grant.scope.completesJob) {
          await mutate("end_scope", {
            elapsed: elapsed(),
            message:
              "All operations in this approval are confirmed. This authorization has ended; checking the remaining job objective.",
          });
          return true;
        }
        await mutate("finish", {
          status: confirmed ? "completed" : "blocked",
          outcome: confirmed ? "completed" : "uncertain",
          error: confirmed
            ? null
            : "The approved operation limit was reached. Verify saved provider receipts before any further action.",
          message: confirmed
            ? "All approved operations were confirmed. Job approval has ended."
            : "Approved operations are reserved; verification is required before further changes.",
          elapsed: elapsed(),
        });
        return true;
      }
      requireStepBudget();
      if (!job.state.pending) {
        scopedAction = { ...next };
        step = {
          name: `Perform ${operationLabel(next)}`,
          employeeId: job.employee_id,
          toolkit: next.toolkit,
          tool: next.tool,
          instruction: job.objective,
          arguments: next.args,
          approval: true,
        };
        await mutate("plan", {
          step,
          message: `Preparing approved operation ${operationLabel(next)}.`,
        });
      }
    }

    const internal = employeeRequest(job.objective);
    if (internal?.operation === "internal_employee_creation") {
      if (
        history.some(
          (s) =>
            s.status === "completed" &&
            s.action?.tool === "AGENTOS_CREATE_EMPLOYEES" &&
            s.output?.successful === true,
        )
      ) {
        await mutate("finish", {
          status: "completed",
          outcome: "completed",
          elapsed: elapsed(),
          message:
            "Internal AI employee creation confirmed. The new employees are paused.",
        });
        return true;
      }
      if (!step) {
        step = {
          name: "Create internal AI employees",
          employeeId: job.employee_id,
          toolkit: "agentos",
          tool: "AGENTOS_CREATE_EMPLOYEES",
          instruction: job.objective,
          arguments: {
            names: internal.names,
            objective: job.objective,
            requestKey: job.id,
          },
          approval: true,
        };
        await mutate("plan", {
          step,
          message: "Preparing internal employee creation for your review.",
        });
      }
    }
    if (
      definition.execution === "agent" &&
      leadCampaignObjective(job.objective) &&
      !job.state.pending &&
      services.discover
    ) {
      const tools = await services.discover(definition, signal, user, meter, {
        recovery: recoveryHints(history),
      });
      const prerequisite = campaignReadStep(
        job.objective,
        job.employee_id,
        history,
        Array.isArray(tools) ? (tools as CapabilityTool[]) : [],
      );
      if (
        prerequisite &&
        definition.accounts.some((a) => a.toolkit === prerequisite.toolkit)
      ) {
        step = prerequisite;
        await mutate("plan", { step, message: prerequisite.name });
      }
    }
    const read = definition.execution === "agent" && prerequisite(job, history);
    if (read && !job.state.pending) {
      step = read;
      await mutate("plan", {
        step,
        message:
          history.length === 0 && job.input
            ? "New Gmail event received. Retrieving original email."
            : "Retrieving original email.",
      });
    }
    if (!step && definition.execution === "sequential") {
      step = definition.steps[job.cursor];
      if (!step) {
        const missing = completionEvidenceError(definition, outputs);
        if (missing || outputs.some((row) => row.output?.truncated))
          throw new WorkflowFault(
            missing || "Saved evidence is incomplete.",
            false,
            true,
          );
        await mutate("finish", {
          status: "completed",
          outcome: "completed",
          message: "Compiled workflow completed with saved receipts.",
          elapsed: elapsed(),
        });
        return true;
      }
      requireStepBudget();
      await mutate("plan", { step, message: step.name });
    }
    if (!step) {
      if (!services.decide)
        throw new WorkflowFault(
          "The employee runtime does not support autonomous decisions.",
        );
      const availableTools = services.discover
        ? await services.discover(definition, signal, user, meter, {
            recovery: recoveryHints(history),
          })
        : undefined;
      const campaign = leadCampaignObjective(job.objective)
        ? campaignFromObservations(history)
        : undefined;
      let decision = await services.decide(
        user,
        definition,
        {
          ...context,
          previousSteps: compactHistory(history),
          availableTools,
          retrievalRules: sheetRetrievalRules,
          sheetValuesEvidence: verifiedSheetPages(history).map((r) => ({
            position: r.position,
            spreadsheetId: r.spreadsheetId,
            range: r.page.range,
            rows: r.page.values.length,
            logId: r.logId,
          })),
          campaignPreview: campaign
            ? {
                complete: campaign.complete,
                counts: campaign.counts,
                missingRanges: campaign.missingRanges,
                blockers: campaign.blockers,
                instruction:
                  "Exact recipient/subject/body preview is available from saved row receipts. This does not authorize sending.",
              }
            : undefined,
          savedReads: readReuseContext(history),
          efficiencyRules:
            "Use successful saved observations and step references before requesting another app call. Do not repeat the same search, listing, metadata lookup, or full-record fetch already present in this job. Process independent records from the returned page directly; paginate only when a continuation is present and more records are needed. After a write, fetch only what is necessary to verify its outcome. A final evidence-based summary does not require another app call. Never claim completion without confirmed results, and do not replay writes.",
          remainingActions: definition.limits.steps - job.cursor,
          remainingToolCalls: definition.limits.toolCalls - job.tool_calls,
          gradePolicy:
            "Extract grades only from successful saved source content. Never use trigger previews as retrieval evidence. For an 80% threshold, 80% or higher meets the threshold; below 80% needs encouragement. Include the exact source grade in the reply. Bind recipient and thread to that source.",
          rule: "Failed and irrelevant reads are observations, not completion. Use narrower queries, pagination and alternative permitted tools. Full receipts remain accessible through step references.",
        },
        signal,
        meter,
      );
      // A file download or an unsupported parsing claim cannot end a cell-content objective.
      if (
        needsSheetValues(job.objective) &&
        (!verifiedSheetPages(history).length ||
          (leadCampaignObjective(job.objective) && !campaign?.complete)) &&
        (decision.kind !== "action" ||
          /DOWNLOAD|EXPORT/.test(decision.step.tool || ""))
      ) {
        const candidates = Array.isArray(availableTools)
          ? (availableTools as CapabilityTool[])
          : [];
        const hasValues = verifiedSheetPages(history).length > 0;
        const needsGrid = hasValues && !campaign;
        const fallback = candidates.find(
          (t) =>
            (needsGrid
              ? /spreadsheet.*(?:info|metadata)|metadata.*spreadsheet/i.test(
                  `${t.slug.replaceAll("_", " ")} ${t.name} ${t.description}`,
                )
              : isSheetValueReader(t)) &&
            !history.some(
              (s) => s.action?.tool === t.slug && s.status === "failed",
            ),
        );
        const toolkit =
          fallback &&
          (typeof fallback.toolkit === "string"
            ? fallback.toolkit
            : fallback.toolkit?.slug);
        if (
          fallback &&
          toolkit &&
          definition.accounts.some((a) => a.toolkit === toolkit)
        ) {
          decision = {
            kind: "action",
            explanation:
              "Read actual cell values before deciding whether spreadsheet content is accessible.",
            step: {
              name: "Read worksheet header and lead sample",
              employeeId: job.employee_id,
              toolkit,
              tool: fallback.slug,
              instruction:
                job.objective +
                "\n" +
                sheetRetrievalRules +
                (needsGrid
                  ? " Read only spreadsheet properties including the exact worksheet grid row count. Do not download or include grid data. Reuse the verified spreadsheet ID."
                  : campaign?.missingRanges[0]
                    ? ` Read only rows ${campaign.missingRanges[0].start} through ${Math.min(campaign.missingRanges[0].start + 24, campaign.missingRanges[0].end)} from worksheet '${campaign.sheetName.replaceAll("'", "''")}', columns A:J, spreadsheet ${campaign.spreadsheetId}. Use the selected schema's actual range fields.`
                    : " Read only the verified worksheet header and first three data rows now. Reuse identifiers from prior observations."),
              arguments: {},
              approval: false,
            },
          };
        } else if (decision.kind === "complete") {
          throw new WorkflowFault(
            "No successful cell-values receipt establishes spreadsheet content. The objective remains incomplete.",
            false,
            true,
          );
        }
      }
      if (
        decision.kind === "complete" &&
        leadCampaignObjective(job.objective) &&
        !campaign?.complete
      )
        throw new WorkflowFault(
          "The complete campaign preview is not verified. Read remaining bounded ranges and verify the worksheet header and grid bounds before reporting completion.",
          false,
          true,
        );
      if (decision.kind === "blocked") {
        const repair = reconsiderBlocked(
          decision.summary,
          availableTools,
          history,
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
        const receipts = outputs.filter(
          (s) =>
            s.action && s.output?.successful === true && !s.output.truncated,
        );
        if (decision.kind === "complete" && !receipts.length)
          throw new WorkflowFault(
            "The employee has no verified tool result supporting completion. Retrieve the necessary authorized source records.",
            false,
            false,
          );
        if (decision.kind === "complete") {
          const missing = objectiveEvidenceError(job.objective, outputs);
          if (missing) throw new WorkflowFault(missing);
        }
        // Require a separate evidence-based coverage check, not a claim in a planning message.
        if (decision.kind === "complete" && services.verify) {
          const verdict = await services.verify(
            user,
            definition,
            {
              previousSteps: compactHistory(history),
              proposedSummary: decision.summary,
            },
            signal,
            meter,
          );
          const verifiedPositions = verifiedCompletionPositions(outputs);
          if (
            !verdict.complete ||
            !verdict.positions.length ||
            verdict.positions.some((p) => !verifiedPositions.has(p))
          )
            throw new WorkflowFault(
              "The available receipts do not establish completion. " +
                verdict.summary,
              false,
              false,
            );
          decision.summary = verdict.summary;
        }
        await mutate("finish", {
          status: decision.kind === "complete" ? "completed" : "blocked",
          outcome:
            decision.kind === "complete"
              ? "completed"
              : receipts.length
                ? "partially_completed"
                : "blocked",
          error: decision.kind === "blocked" ? decision.summary : null,
          elapsed: elapsed(),
          message:
            decision.kind === "complete"
              ? "Job completed. " + decision.summary
              : decision.summary,
        });
        return true;
      }
      requireStepBudget();
      step = decision.step;
      if (
        step.employeeId !== job.employee_id ||
        !definition.accounts.some((a) => a.toolkit === step!.toolkit)
      )
        throw new WorkflowFault(
          "The proposed operation is outside this job's employee or connected accounts.",
          false,
          true,
        );
      await mutate("plan", {
        step,
        message: /^GMAIL_.*(SEND|REPLY)/.test(step.tool || "")
          ? "Preparing reply."
          : step.processing
            ? "The employee is processing retrieved data."
            : `The employee is checking ${step.toolkit.replaceAll("_", " ")}.`,
      });
    }
    requireStepBudget();
    if (step.condition) {
      const source = outputs.find(
        (row) => row.position === step!.condition!.step,
      )?.output;
      if (
        source?.successful !== true ||
        source.truncated ||
        field(source, step.condition.path) === undefined
      )
        throw new WorkflowFault(
          "Branch requires complete verified source data.",
          false,
          true,
        );
      if (field(source, step.condition.path) !== step.condition.equals) {
        await mutate("processed", {
          output: { skipped: true },
          message: "Condition did not match.",
          elapsed: elapsed(),
        });
        return true;
      }
    }
    if (step.processing) {
      const processing = {
        ...step.processing,
        input: resolveReferences(step.processing.input, context, job.cursor),
      };
      let output: unknown;
      if (processing.operation === "semantic") {
        if (!processing.outputSchema || !services.process)
          throw new WorkflowFault(
            "AI processing requires a structured output schema.",
          );
        if (JSON.stringify(processing.input).length > 24000)
          throw new WorkflowFault(
            "Processing input is too large. Select the necessary content fields or a smaller group of records through explicit references.",
          );
        output = await services.process(step, processing.input, signal, meter);
        validateProcessingOutput(processing.outputSchema, output);
      } else {
        output = processData(processing);
        if (processing.outputSchema)
          validateProcessingOutput(processing.outputSchema, output);
      }
      await mutate("processed", {
        output: {
          successful: true,
          data: output,
          processing: {
            operation: processing.operation,
            sourcePositions: referencedSourcePositions(step.processing.input),
          },
        },
        elapsed: elapsed(),
        message: "Processed the retrieved data.",
      });
      return true;
    }
    const resolved = {
      ...step,
      arguments: resolveReferences(
        step.arguments,
        context,
        job.cursor,
      ) as Record<string, unknown>,
    };
    action =
      job.state.pending ||
      scopedAction ||
      (await services.prepare(
        user,
        resolved,
        leadCampaignObjective(job.objective) &&
          resolved.toolkit === "googlesheets"
          ? { ...context, previousSteps: compactHistory(history, 10000) }
          : context,
        signal,
        meter,
      ));
    const missing = prerequisite(job, history, action);
    if (missing) {
      if (job.state.pending)
        throw new WorkflowFault(
          "The approved source evidence is unavailable. Create a fresh Review checkpoint.",
          false,
          true,
        );
      step = missing;
      await mutate("plan", {
        step,
        message: "Retrieving original email before preparing the reply.",
      });
      action = await services.prepare(user, step, context, signal, meter);
      if (action.write)
        throw new WorkflowFault(
          "The source prerequisite must be a read operation.",
          false,
          true,
        );
    }
    if (
      action.write &&
      /^GMAIL_.*(SEND|REPLY)/.test(action.tool) &&
      (leadCampaignObjective(job.objective) ||
        bulkMailSend(job.objective, action.args))
    )
      throw new WorkflowFault(bulkCampaignBlockedMessage, false, true);
    if (action.write && unresolvedTruncatedReads(history).length)
      throw new WorkflowFault(
        "The source is truncated. Retrieve a bounded complete source for the same query before preparing an external effect.",
      );
    if (action.batch && !(await store.supportsNativeBatch?.()))
      throw new WorkflowFault(
        "Batch execution storage is not configured yet. No provider changes were made; use a verified single-record operation until the batch migration is applied.",
        false,
        true,
      );
    action = bindSources(job, action, history);
    if (action.write)
      action.approval =
        job.mode === "review" ||
        step.approval ||
        !automaticAction(definition, step, action);
    if (
      /^GMAIL_.*(SEND|REPLY)/.test(action.tool) &&
      !observedRoutineReply(action, outputs)
    )
      action.approval = true;
    const scopedAllowed =
      action.write &&
      action.approval &&
      (await store.scopeAllows?.(job, action)) === true;
    await services.authorize(
      user,
      step,
      action,
      signal,
      definition,
      scopedAllowed ? { jobScoped: true } : undefined,
    );
    if (!job.state.pending)
      await mutate("prepare", {
        action,
        hash: hash(action),
        ...(action.sources?.[0]?.data &&
        gradeFrom(action.sources[0].data as Record<string, unknown>) !==
          undefined
          ? {
              message: `Detected exam grade: ${gradeFrom(action.sources[0].data as Record<string, unknown>)}%. Reply prepared.`,
            }
          : {}),
      });
    if (
      action.approval &&
      job.state.approvedHash !== hash(action) &&
      !scopedAllowed
    ) {
      await mutate("review", {
        elapsed: elapsed(),
        message:
          "Waiting for your approval. Review the exact proposed change and source.",
      });
      return true;
    }
    const cachedRead = reusableRead(action, history);
    if (cachedRead?.output) {
      await mutate("processed", {
        output: { ...cachedRead.output, reusedFrom: cachedRead.position },
        elapsed: elapsed(),
        message: `Reused the saved ${action.toolkit} result. No additional app call was needed.`,
      });
      return true;
    }
    const equivalentFailure = !action.write
      ? history.find(
          (s) =>
            s.status === "failed" &&
            s.action?.tool === action!.tool &&
            s.action.accountId === action!.accountId &&
            s.action.version === action!.version &&
            dispatchHash(s.action as Action) === dispatchHash(action!),
        )
      : undefined;
    const previousDiagnostic = (
      equivalentFailure?.output as
        { diagnostic?: { retryable?: boolean } } | undefined
    )?.diagnostic;
    if (
      equivalentFailure &&
      (!previousDiagnostic?.retryable ||
        history.filter(
          (s) =>
            s.status === "failed" &&
            s.action &&
            dispatchHash(s.action as Action) === dispatchHash(action!),
        ).length >= 3)
    )
      throw new WorkflowFault(
        (equivalentFailure.error || "This equivalent read already failed.") +
          " Choose a different capability or corrected arguments; the equivalent failed read was not dispatched again.",
        false,
        true,
      );
    if (
      action.batch &&
      action.batch.itemCount >
        (definition.limits.externalActions ?? definition.limits.steps) -
          job.external_actions
    )
      throw new WorkflowFault(
        "The batch exceeds the configured remaining change budget. Prepare a smaller chunk; saved progress is retained.",
        false,
        true,
      );
    await services.employee(
      user,
      job.employee_id,
      job.tool_calls + 1,
      employeeAuthorization,
    );
    await services.meter?.(user, "tool_calls", `${job.id}:tool:${job.cursor}`);
    await mutate("charge", { kind: "tool" });
    await mutate("dispatch", {
      fingerprint: dispatchHash(action),
      sourceKey: action.write ? mailRecord(action) : undefined,
    });
    dispatched = true;
    const rawOutput = await services.execute(user, action, signal, jobKey(job));
    const output =
      action.toolkit === "gmail" && !action.write
        ? normalizeGmailRead(rawOutput)
        : rawOutput;
    await mutate("receipt", {
      position: job.cursor,
      output,
      elapsed: elapsed(),
      message: action.write
        ? `${action.toolkit} confirmed the action.`
        : action.toolkit === "gmail" && /FETCH_MESSAGE_BY_/.test(action.tool)
          ? (output as { successful?: boolean })?.successful === true
            ? "Email retrieved successfully."
            : "Gmail retrieval failed. Inspect the saved provider receipt."
          : `Retrieved results from ${action.toolkit}.`,
    });
    const batchResults = (
      output as {
        batchItems?: import("../batch/capabilities").BatchItemResult[];
      }
    )?.batchItems;
    if (batchResults?.some((item) => item.state !== "confirmed")) return true;
  } catch (error) {
    if (
      action?.toolkit === "agentos" &&
      error instanceof AppError &&
      [400, 403, 409].includes(error.status)
    )
      dispatched = false;
    const diagnostic =
      error instanceof WorkflowFault && error.diagnostic
        ? error.diagnostic
        : executionDiagnostic(error, action);
    const failureHistory = await store.history(job!);
    const matchingFailures = failureHistory.filter((s) => {
      const previous = (
        s.output as { diagnostic?: { fingerprint?: string } } | undefined
      )?.diagnostic;
      return previous
        ? previous.fingerprint === diagnostic.fingerprint
        : s.error === diagnostic.message;
    }).length;
    const recovery = recoveryDecision({
      diagnostic,
      dispatched,
      write: !!action?.write,
      consecutiveFailures: job!.attempts,
      matchingFailures,
    });
    const uncertain = recovery.kind === "uncertain";
    const message =
      error instanceof IntentPolicyError ||
      error instanceof WorkflowFault ||
      error instanceof AppError
        ? error.message
        : error instanceof z.ZodError
          ? "The proposed operation failed schema validation: " +
            error.issues
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("; ")
              .slice(0, 1200)
          : error instanceof SyntaxError
            ? "The employee returned malformed JSON. Return a valid operation matching the schema."
            : error instanceof Error &&
                /timeout|timed out|aborted/i.test(error.message)
              ? `${action?.toolkit === "gmail" ? "Gmail source retrieval" : "The operation"} timed out. Retry after checking the connection.`
              : error instanceof Error &&
                  /^The proposed action|^The app's input schema/.test(
                    error.message,
                  )
                ? error.message
                : error instanceof Error &&
                    /reference|source data|comparison|finite numbers|selection|Filtering|Summation/.test(
                      error.message,
                    )
                  ? error.message
                  : diagnostic.message;
    try {
      if (uncertain)
        await mutate("finish", {
          status: "uncertain",
          error:
            "The external action outcome is unknown. Inspect the provider before retrying.",
          elapsed: elapsed(),
          message:
            "The external action could not be verified. It will not be repeated automatically.",
        });
      else if (
        error instanceof IntentPolicyError ||
        recovery.kind === "stop" ||
        (error instanceof WorkflowFault && error.pause) ||
        /budget|already dispatched/i.test(message)
      )
        await mutate("finish", {
          status: "blocked",
          outcome:
            diagnostic.kind === "reconnection"
              ? "waiting_reconnection"
              : diagnostic.kind === "unsupported"
                ? "unsupported"
                : (await store.history(job!)).some(
                      (s) =>
                        s.status === "completed" &&
                        s.output?.successful === true,
                    )
                  ? "partially_completed"
                  : "blocked",
          error: message,
          elapsed: elapsed(),
          message,
        });
      else
        await mutate("failure", {
          error: message,
          diagnostic,
          elapsed: elapsed(),
          delay: Math.ceil(recovery.delayMs / 1000),
          message,
        });
    } catch {
      /* Paused/cancelled leases cannot be revived by late errors. */
    }
  }
  return true;
}
