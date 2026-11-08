import { createHash } from "node:crypto";
import { canonical } from "../workflows/store";
import { employeeRequest } from "../employee-intent";
import {
  jobApprovalRule,
  namedOperationList,
  operationLabel,
} from "./approval-rules";
import { AppError } from "../security";
import type { Action } from "../workflows/schema";
import type { Job, JobStep } from "./schema";
export type ScopedOperation = Pick<
  Action,
  "tool" | "toolkit" | "accountId" | "version" | "args"
> & { write: true; approval: true };
export type JobApprovalManifest = {
  jobId: string;
  organizationId: string;
  userId: string;
  jobVersion: number;
  objective: string;
  definition: Job["definition"];
  accountId: string;
  toolkit: string;
  tool: string;
  boardId?: string;
  resource: Record<string, unknown>;
  operationLabel: string;
  completesJob: boolean;
  source: "named_records" | "prepared_operations";
  expiresAt: string;
  requestedNames: string[];
  actions: ScopedOperation[];
  operationLimit: number;
  limits: { steps: number; toolCalls: number; externalActions: number };
  exclusions: string;
};
export type JobApprovalScope = {
  id: string;
  job_version: number;
  status: "active" | "expired" | "revoked";
  scope: JobApprovalManifest;
  used_count: number;
  consumed_keys: string[];
  consumed_operations?: ReturnType<typeof operationSpec>[];
};
export function operationSpec(
  action: Pick<Action, "tool" | "toolkit" | "accountId" | "version" | "args">,
) {
  return {
    tool: action.tool,
    toolkit: action.toolkit,
    accountId: action.accountId,
    version: action.version,
    args: action.args,
  };
}
export function sameOperation(
  a: Parameters<typeof operationSpec>[0],
  b: Parameters<typeof operationSpec>[0],
) {
  return canonical(operationSpec(a)) === canonical(operationSpec(b));
}
export function buildJobApproval(
  job: Job,
  history: JobStep[],
  now = Date.now(),
): { manifest: JobApprovalManifest; manifestHash: string } {
  const pending = job.state.pending;
  const match = pending && jobApprovalRule(pending);
  if (
    job.status !== "waiting_approval" ||
    !pending ||
    !match ||
    !pending.write ||
    !pending.approval ||
    !pending.version ||
    pending.version === "latest"
  )
    throw new AppError(
      "Job approval is available only for supported routine operations with exact prepared contents and a bounded resource. Other actions require individual approval.",
      409,
    );
  if (
    !job.definition.accounts.some(
      (a) => a.toolkit === pending.toolkit && a.accountId === pending.accountId,
    )
  )
    throw new AppError(
      "The connected account is outside this job's scope.",
      403,
    );
  const expiresAt = job.state.approvalExpires;
  if (
    !expiresAt ||
    !Number.isFinite(Date.parse(expiresAt)) ||
    Date.parse(expiresAt) <= now
  )
    throw new AppError("Approval is unavailable or expired.", 409);
  const requested = employeeRequest(job.objective);
  const names = requested?.names || namedOperationList(job.objective);
  const nameField = match.rule.nameField;
  if (names && nameField && !names.includes(String(pending.args[nameField])))
    throw new AppError(
      "The prepared operation does not match the explicitly requested names. Review it before approving a batch.",
      409,
    );
  let planned: ScopedOperation[] = [];
  if (
    names &&
    nameField &&
    typeof pending.args[nameField] === "string" &&
    names.includes(String(pending.args[nameField]))
  ) {
    planned = names.map((name) => ({
      ...operationSpec(pending),
      args: { ...pending.args, [nameField]: name },
      write: true,
      approval: true,
    }));
  } else {
    // Literal, already prepared stage specifications are another finite source.
    // Never approve unresolved references or instructions that might later change contents.
    planned = job.definition.steps
      .filter(
        (step) =>
          step.tool === pending.tool &&
          step.toolkit === pending.toolkit &&
          Object.keys(step.arguments).length > 0 &&
          !JSON.stringify(step.arguments).includes('"$ref"'),
      )
      .map((step) => ({
        ...operationSpec(pending),
        args: step.arguments,
        write: true,
        approval: true,
      }));
    if (!planned.some((a) => sameOperation(a, pending)))
      throw new AppError(
        "Alex needs an exact remaining operation list before job approval. Provide named records or prepare concrete stage contents; individual approval remains available.",
        409,
      );
  }
  if (
    !planned.length ||
    new Set(planned.map((a) => canonical(operationSpec(a)))).size !==
      planned.length
  )
    throw new AppError(
      "Duplicate approved operation specifications are not allowed.",
      409,
    );
  const attempted: Action[] = [];
  for (const step of history) {
    const a = step.action;
    if (!a?.write || a.tool !== pending.tool || a.toolkit !== pending.toolkit)
      continue;
    if (!(
      (step.status === "completed" && step.output?.successful === true) ||
      step.dispatch_token
    ))
      continue;
    const relevant =
      nameField && names
        ? names.includes(String(a.args?.[nameField]))
        : planned.some((p) => sameOperation(p, a as Action));
    if (!relevant) continue;
    const prior = jobApprovalRule(a as Action);
    if (
      a.accountId !== pending.accountId ||
      !prior ||
      canonical(prior.resource) !== canonical(match.resource)
    )
      throw new AppError(
        "Earlier operations used another resource or account. Review the job's destination before batch approval.",
        409,
      );
    if (step.status !== "completed" || step.output?.successful !== true)
      throw new AppError(
        "An earlier write is unresolved. Verify its provider receipt before approving more operations.",
        409,
      );
    attempted.push(a as Action);
  }
  const actions = planned.filter(
    (a) =>
      !attempted.some((p) =>
        nameField
          ? p.args[nameField] === a.args[nameField]
          : sameOperation(p, a),
      ),
  );
  if (!actions.length || !actions.some((a) => sameOperation(a, pending)))
    throw new AppError(
      "This operation was already attempted. Verify its saved receipt before another write.",
      409,
    );
  for (const action of actions) {
    const current = jobApprovalRule(action);
    if (!current || canonical(current.resource) !== canonical(match.resource))
      throw new AppError(
        "The batch changes its approved target resource or includes a restricted operation.",
        409,
      );
  }
  const limits = {
    steps: Math.max(
      job.definition.limits.steps,
      job.cursor + actions.length + 1,
    ),
    toolCalls: Math.max(
      job.definition.limits.toolCalls,
      job.tool_calls + actions.length,
    ),
    externalActions: Math.max(
      job.definition.limits.externalActions || 0,
      job.external_actions + actions.length,
    ),
  };
  if (actions.length > 40 || Object.values(limits).some((n) => n > 40))
    throw new AppError(
      "This batch exceeds the job's maximum execution limits. Use a smaller, separately reviewed batch.",
      409,
    );
  const manifest: JobApprovalManifest = {
    jobId: job.id,
    organizationId: job.organization_id,
    userId: job.user_id,
    jobVersion: job.job_version ?? 1,
    objective: job.objective,
    definition: job.definition,
    accountId: pending.accountId,
    toolkit: pending.toolkit,
    tool: pending.tool,
    resource: match.resource,
    operationLabel: match.rule.label,
    source: names && nameField ? "named_records" : "prepared_operations",
    completesJob: requested?.operation === "external_employee_records",
    ...(pending.toolkit === "monday"
      ? { boardId: String(pending.args.board_id) }
      : {}),
    expiresAt,
    requestedNames: planned.map(operationLabel),
    actions,
    operationLimit: actions.length,
    limits,
    exclusions:
      "No other operations, resources, accounts or contents. No email campaigns, messages, payments, payroll, invitations, permission changes or destructive actions. Ends with this job or at expiration.",
  };
  return {
    manifest,
    manifestHash: createHash("sha256")
      .update(canonical(manifest))
      .digest("hex"),
  };
}
