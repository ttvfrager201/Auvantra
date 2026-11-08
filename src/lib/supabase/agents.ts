import type { SupabaseClient } from "@supabase/supabase-js";
import type { Agent, Workspace } from "../types";
import { AppError } from "../security";
export type AgentRow = {
  id: string;
  name: string;
  template: Agent["role"];
  instructions: string;
  status: Agent["status"];
  tool_limit: number;
};
export const toAgent = (row: AgentRow): Agent => ({
  id: row.id,
  name: row.name,
  role: row.template,
  instructions: row.instructions,
  status: row.status,
  toolLimit: row.tool_limit,
});
export function agentError(error: { code?: string; message: string }): never {
  if (error.code === "P0002") throw new AppError("Employee not found.", 404);
  if (error.code === "42501")
    throw new AppError("Only workspace owners can change employees.", 403);
  if (error.code === "P0001") throw new AppError(error.message, 409);
  if (["23514", "23502", "22P02", "22023"].includes(error.code || ""))
    throw new AppError("Employee fields or limits are invalid.", 400);
  throw new AppError("Could not save employees. Please try again.", 503);
}
export async function listAgents(
  client: SupabaseClient,
  organizationId: string,
) {
  const { data, error } = await client
    .from("agents")
    .select("id,name,template,instructions,status,tool_limit")
    .eq("organization_id", organizationId)
    .is("deleted_at", null)
    .order("created_at")
    .order("id");
  if (error) agentError(error);
  return (data as AgentRow[]).map(toAgent);
}
export async function createAgent(
  client: SupabaseClient,
  organizationId: string,
  input: Omit<Agent, "id">,
) {
  const { data, error } = await client
    .rpc("create_agent", {
      p_organization_id: organizationId,
      p_name: input.name,
      p_template: input.role,
      p_instructions: input.instructions,
      p_status: input.status,
      p_tool_limit: input.toolLimit,
    })
    .single<AgentRow>();
  if (error) agentError(error);
  return toAgent(data);
}
export async function updateAgent(
  client: SupabaseClient,
  organizationId: string,
  id: string,
  changes: Partial<Omit<Agent, "id">>,
) {
  const { data, error } = await client
    .rpc("update_agent", {
      p_organization_id: organizationId,
      p_agent_id: id,
      p_changes: changes,
    })
    .single<AgentRow>();
  if (error) agentError(error);
  return toAgent(data);
}
export async function archiveAgent(
  client: SupabaseClient,
  organizationId: string,
  id: string,
) {
  const { error } = await client.rpc("archive_agent", {
    p_organization_id: organizationId,
    p_agent_id: id,
  });
  if (error) agentError(error);
}
export async function demoPlan(
  client: SupabaseClient,
  organizationId: string,
  plan: Workspace["plan"],
) {
  const { error } = await client.rpc("set_demo_plan", {
    p_organization_id: organizationId,
    p_plan: plan,
  });
  if (error) agentError(error);
}

/** Atomic, replay-safe batch uses the same create_agent permission/capacity service. */
export async function createAgentsBatch(
  client: SupabaseClient,
  organizationId: string,
  names: string[],
  requestKey: string,
) {
  const { data, error } = await client.rpc("create_agents_batch", {
    p_organization_id: organizationId,
    p_names: names,
    p_request_key: requestKey,
  });
  if (error) agentError(error);
  return (data as AgentRow[]).map(toAgent);
}
