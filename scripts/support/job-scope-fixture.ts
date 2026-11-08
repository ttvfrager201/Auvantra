import { randomUUID } from "node:crypto";
import { definitionSchema, type Action } from "../../src/lib/workflows/schema";
import type { Job, JobStep } from "../../src/lib/jobs/schema";
import { buildJobApproval } from "../../src/lib/jobs/scoped-approval";
import { hash } from "../../src/lib/workflows/store";
export const scopeOrg = "20000000-0000-4000-8000-000000000001";
export const scopeUser = "10000000-0000-4000-8000-000000000001";
export const scopeEmployee = "30000000-0000-4000-8000-000000000001";
export function scopeFixture() {
  const objective =
    "Create 20 board items in Monday.com named Employee1 through Employee20.";
  const action: Action = {
    toolkit: "monday",
    tool: "MONDAY_CREATE_ITEM",
    accountId: "test-account",
    version: "2026-01-01",
    args: { board_id: "test-board", item_name: "Employee3" },
    write: true,
    approval: true,
  };
  const definition = definitionSchema.parse({
    name: "Employee board records",
    execution: "agent",
    approvalMode: "manual",
    employeeId: scopeEmployee,
    trigger: "manual",
    purpose: objective,
    originalObjective: objective,
    accounts: [{ toolkit: "monday", accountId: "test-account" }],
    limits: {
      steps: 20,
      modelCalls: 80,
      toolCalls: 20,
      externalActions: 20,
      runtimeMs: 900000,
    },
    steps: [
      {
        name: "Create records",
        employeeId: scopeEmployee,
        toolkit: "monday",
        tool: action.tool,
        instruction: objective,
        arguments: action.args,
      },
    ],
  });
  const now = new Date().toISOString();
  const job: Job = {
    id: randomUUID(),
    organization_id: scopeOrg,
    user_id: scopeUser,
    employee_id: scopeEmployee,
    objective,
    mode: "review",
    status: "waiting_approval",
    definition,
    state: {
      pending: action,
      pendingHash: hash(action),
      approvalExpires: new Date(Date.now() + 3600000).toISOString(),
      planned: definition.steps[0],
    },
    cursor: 2,
    model_calls: 3,
    tool_calls: 3,
    external_actions: 2,
    runtime_ms: 0,
    attempts: 0,
    lease_token: null,
    available_at: now,
    created_at: now,
    updated_at: now,
    error: null,
    parent_id: null,
    schedule: null,
    next_at: null,
    event_instance: null,
    event_account: null,
    input: null,
    job_version: 1,
  };
  const history: JobStep[] = [1, 2].map((n) => ({
    position: n - 1,
    status: "completed",
    action: { ...action, args: { ...action.args, item_name: `Employee${n}` } },
    dispatch_token: randomUUID(),
    output: {
      successful: true,
      logId: `fixture-${n}`,
      data: { id: `record-${n}`, name: `Employee${n}` },
    },
  }));
  return { job, action, history, ...buildJobApproval(job, history) };
}
