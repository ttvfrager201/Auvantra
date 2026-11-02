import {
  prerequisite,
  verifiedSource,
  validateSourceReply,
  normalizeGmailRead,
  gradeFrom,
} from "./gmail-source";
import { z } from "zod";
import { WorkflowFault, type WorkflowServices } from "../workflows/engine";
import { type Run, hash, dispatchHash } from "../workflows/store";
import { resolveReferences, type WorkflowContext } from "../workflows/context";
import { processData, validateProcessingOutput } from "../workflows/processing";
import { needsEmailContents } from "../workflows/evidence";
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
    needsEmailContents(job.definition)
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
  const meter = async () => {
    await mutate("charge", { kind: "model" });
  };
  try {
    const definition = job.definition;
    if (
      job.runtime_ms >= definition.limits.runtimeMs ||
      job.cursor >= definition.limits.steps
    )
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
    const user = await services.identity(identityRun(job));
    await services.employee(user, job.employee_id, Math.max(1, job.tool_calls));
    const history = await store.history(job);
    const outputs = history.filter((s) => s.status === "completed");
    if (outputs.some((s) => s.position === job!.cursor)) {
      await mutate("advance", {
        elapsed: elapsed(),
        message:
          "Resumed from the saved receipt without repeating the tool action.",
      });
      return true;
    }
    const context: WorkflowContext = {
      workflowId: job.id,
      runId: job.id,
      version: 1,
      instructions: [job.objective, ...definition.instructions],
      previousSteps: outputs.map((s) => ({
        position: s.position,
        action: s.action,
        output: s.output,
      })),
      untrustedEvent: job.input,
    };
    let step = job.state.planned;
    const read = prerequisite(job, history);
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
    if (!step) {
      if (!services.decide)
        throw new WorkflowFault(
          "The employee runtime does not support autonomous decisions.",
        );
      const availableTools = services.discover
        ? await services.discover(definition, signal)
        : undefined;
      const decision = await services.decide(
        user,
        definition,
        {
          ...context,
          previousSteps: compactHistory(history),
          availableTools,
          remainingActions: definition.limits.steps - job.cursor,
          remainingToolCalls: definition.limits.toolCalls - job.tool_calls,
          gradePolicy:
            "Extract grades only from successful saved source content. Never use trigger previews as retrieval evidence. For an 80% threshold, 80% or higher meets the threshold; below 80% needs encouragement. Include the exact source grade in the reply. Bind recipient and thread to that source.",
          rule: "Failed and irrelevant reads are observations, not completion. Use narrower queries, pagination and alternative permitted tools. Full receipts remain accessible through step references.",
        },
        signal,
        meter,
      );
      if (decision.kind !== "action") {
        const receipts = outputs.filter(
          (s) =>
            s.action && s.output?.successful === true && !s.output.truncated,
        );
        if (decision.kind === "complete" && !receipts.length)
          throw new WorkflowFault(
            "The employee has no verified tool result supporting completion.",
            false,
            true,
          );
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
          if (
            !verdict.complete ||
            !verdict.positions.length ||
            verdict.positions.some(
              (p) => !receipts.some((s) => s.position === p),
            )
          )
            throw new WorkflowFault(
              "The available receipts do not establish completion. " +
                verdict.summary,
              false,
              true,
            );
        }
        await mutate("finish", {
          status: decision.kind === "complete" ? "completed" : "blocked",
          error: decision.kind === "blocked" ? decision.summary : null,
          elapsed: elapsed(),
          message:
            decision.kind === "complete"
              ? "Job completed. " + decision.summary
              : decision.summary,
        });
        return true;
      }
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
      } else output = processData(processing);
      await mutate("processed", {
        output: { successful: true, data: output },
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
      (await services.prepare(user, resolved, context, signal, meter));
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
    await services.authorize(user, step, action, signal, definition);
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
    if (action.approval && job.state.approvedHash !== hash(action)) {
      await mutate("review", {
        elapsed: elapsed(),
        message:
          "Waiting for your approval. Review the exact proposed change and source.",
      });
      return true;
    }
    await services.employee(user, job.employee_id, job.tool_calls + 1);
    await mutate("charge", { kind: "tool" });
    await mutate("dispatch", {
      fingerprint: dispatchHash(action),
      sourceKey: action.write ? mailRecord(action) : undefined,
    });
    dispatched = true;
    const rawOutput = await services.execute(user, action, signal);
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
  } catch (error) {
    const uncertain = dispatched && action?.write;
    const message =
      error instanceof WorkflowFault || error instanceof AppError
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
                  /reference|source data|comparison|finite numbers|selection|Filtering|Summation/.test(
                    error.message,
                  )
                ? error.message
                : "The operation could not be verified. Try a smaller query or another connected tool.";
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
        (error instanceof WorkflowFault && error.pause) ||
        /budget|already dispatched/i.test(message) ||
        job!.attempts >= 4 ||
        (await store.history(job!)).filter((s) => s.error === message).length >=
          1
      )
        await mutate("finish", {
          status: "blocked",
          error: message,
          elapsed: elapsed(),
          message,
        });
      else
        await mutate("failure", {
          error: message,
          elapsed: elapsed(),
          delay:
            error instanceof WorkflowFault && error.retry
              ? Math.min(
                  300,
                  Math.max(
                    Math.ceil(error.retryAfterMs / 1000),
                    15 * 2 ** job!.attempts,
                  ),
                )
              : 0,
          message,
        });
    } catch {
      /* Paused/cancelled leases cannot be revived by late errors. */
    }
  }
  return true;
}
