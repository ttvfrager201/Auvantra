import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Viewer } from "./types";
import { AppError } from "./security";
import { employeeRequest } from "./employee-intent";
import { createAgentsBatch } from "./supabase/agents";
import { deterministicIntent, enforcePolicy } from "./intent-policy";
export const internalEmployeeCommand = z
  .object({ names: z.array(z.string().trim().min(1).max(60)).min(1).max(100) })
  .strict();
/** Backend binds the proposed operation to the original human request, never a tool result. */
export async function createInternalEmployees(
  client: SupabaseClient,
  viewer: Viewer,
  original: string,
  proposed: unknown,
  requestId: string,
) {
  if (viewer.role !== "owner")
    throw new AppError("Only workspace owners can create AI employees.", 403);
  const fixed = deterministicIntent(original);
  if (fixed) enforcePolicy(fixed);
  const input = internalEmployeeCommand.parse(proposed);
  const requested = employeeRequest(original);
  if (
    requested?.operation !== "internal_employee_creation" ||
    JSON.stringify(requested.names) !== JSON.stringify(input.names)
  )
    throw new AppError(
      "The proposed employees do not match your internal Auvantra creation request. Specify the exact names and destination in your request.",
      409,
    );
  const employees = await createAgentsBatch(
    client,
    viewer.orgId,
    input.names,
    `chat:${requestId}`,
  );
  return {
    successful: true,
    employees,
    count: employees.length,
    message: `Created ${employees.length} internal Auvantra AI employees in paused status. No external accounts or invitations were created.`,
  };
}

export const internalEmployeeAction = z
  .object({
    names: internalEmployeeCommand.shape.names,
    objective: z.string().min(10).max(4000),
    requestKey: z.uuid(),
  })
  .strict();
export function verifyInternalEmployeeAction(
  viewer: Viewer,
  accountId: string,
  args: unknown,
) {
  if (viewer.role !== "owner" || accountId !== viewer.orgId)
    throw new AppError(
      "Only the workspace owner can authorize internal employee creation.",
      403,
    );
  const input = internalEmployeeAction.parse(args);
  const requested = employeeRequest(input.objective);
  if (
    requested?.operation !== "internal_employee_creation" ||
    JSON.stringify(requested.names) !== JSON.stringify(input.names)
  )
    throw new AppError(
      "Internal employee action does not match the requested destination and names.",
      409,
    );
  return input;
}
