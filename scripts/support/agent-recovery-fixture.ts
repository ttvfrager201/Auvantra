/** In-memory synthetic benchmark support. This never connects to providers or a customer database. */
import { randomUUID } from "node:crypto";
import type { Job, JobRepository, JobStep } from "../../src/lib/jobs/schema";
import {
  definitionSchema,
  stepSchema,
  type Action,
} from "../../src/lib/workflows/schema";
import type {
  Decision,
  WorkflowServices,
} from "../../src/lib/workflows/engine";
import type { Viewer } from "../../src/lib/types";
import { policyResult } from "../../src/lib/intent-policy";
import { scopeFixture } from "./job-scope-fixture";
export function recoveryFixture() {
  const fixture = scopeFixture();
  const job = fixture.job;
  job.objective =
    "Read five CRM contact records and summarize them. Do not make changes.";
  const step = (tool: string, args: Record<string, unknown> = {}) =>
    stepSchema.parse({
      name: "Read contacts",
      toolkit: "crm",
      tool,
      employeeId: job.employee_id,
      instruction: job.objective,
      arguments: args,
    });
  job.definition = definitionSchema.parse({
    ...job.definition,
    name: "Read contacts",
    purpose: job.objective,
    originalObjective: job.objective,
    accounts: [{ toolkit: "crm", accountId: "test-account" }],
    steps: [step("CRM_LIST_CONTACTS", { limit: 5 })],
  });
  job.status = "queued";
  job.state = {};
  job.cursor = 0;
  job.model_calls = 0;
  job.tool_calls = 0;
  job.external_actions = 0;
  const history: JobStep[] = [];
  const calls = { models: 0, executions: 0, preparations: 0 };
  let decision: (context: { previousSteps: JobStep[] }) => Decision = () => ({
    kind: "blocked",
    summary: "No decision configured",
  });
  let execute: (action: Action) => Promise<unknown> = async () => ({
    successful: true,
    logId: "fixture",
    data: { contacts: [] },
  });
  let ablate = false;
  let clock = Date.now();
  const store: JobRepository = {
    claim: async () => {
      if (job.status !== "queued" || Date.parse(job.available_at) > clock)
        return null;
      job.status = "running";
      job.lease_token = randomUUID();
      return structuredClone(job);
    },
    history: async () => structuredClone(history),
    mutate: async (_job, operation, payload = {}) => {
      if (operation === "charge") {
        if (payload.kind === "model") job.model_calls++;
        else job.tool_calls++;
      }
      if (operation === "plan")
        job.state.planned = payload.step as typeof job.state.planned;
      if (operation === "prepare") job.state.pending = payload.action as Action;
      if (operation === "dispatch")
        history.push({
          position: job.cursor,
          status: "dispatched",
          step: job.state.planned,
          action: job.state.pending,
          dispatch_token: randomUUID(),
        });
      if (operation === "receipt") {
        const record = history.find((s) => s.position === job.cursor)!;
        record.status = "completed";
        record.output = payload.output as JobStep["output"];
        job.cursor++;
        job.state = {};
        job.status = "queued";
      }
      if (operation === "processed") {
        history.push({
          position: job.cursor,
          status: "completed",
          action: job.state.pending,
          step: job.state.planned,
          output: payload.output as JobStep["output"],
        });
        job.cursor++;
        job.state = {};
        job.status = "queued";
      }
      if (operation === "failure") {
        job.status = "queued";
        job.attempts++;
        job.available_at = new Date(
          clock + Number(payload.delay || 0) * 1000,
        ).toISOString();
        if (ablate) job.state = {};
      }
      if (operation === "finish") {
        job.status = String(payload.status);
        job.state.outcome = payload.outcome as Job["state"]["outcome"];
      }
      return structuredClone(job);
    },
  };
  const runtime: WorkflowServices = {
    checkIntent: async () =>
      policyResult(
        "ALLOWED_WITH_APPROVAL",
        "SYNTHETIC_READ",
        "Authorized read-only benchmark.",
      ),
    identity: async () =>
      ({
        id: job.user_id,
        orgId: job.organization_id,
        role: "owner",
        email: "fixture@example.invalid",
        name: "Fixture",
      }) as Viewer,
    employee: async () => {},
    authorize: async () => {},
    decide: async (_user, _definition, context, _signal, meter) => {
      calls.models++;
      await meter();
      return decision(context as { previousSteps: JobStep[] });
    },
    prepare: async (_user, planned) => {
      calls.preparations++;
      return {
        toolkit: "crm",
        tool: planned.tool!,
        accountId: "test-account",
        version: "2026-01-01",
        args: planned.arguments,
        write: false,
        approval: false,
      };
    },
    execute: async (_user, action) => {
      calls.executions++;
      return execute(action);
    },
  };
  return {
    job,
    store,
    runtime,
    calls,
    step,
    setDecision: (handler: typeof decision) => {
      decision = handler;
    },
    setExecute: (handler: typeof execute) => {
      execute = handler;
    },
    ablatePreparedReuse: () => {
      ablate = true;
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
}
