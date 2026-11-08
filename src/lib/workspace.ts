import "server-only";
import { runtimeRole } from "./deployment";
import { backendWorkspace } from "./backend-workspace";
import type { Viewer } from "./types";
import { readWorkspace, saveWorkspace, transaction } from "./db";
import { createClient } from "./supabase/server";
import { listAgents, agentError } from "./supabase/agents";
/** Supabase is authoritative for employees and demo plans. Local task code gets a fresh mirror. */
export async function loadWorkspace(user: Viewer) {
  if (runtimeRole() === "frontend") return backendWorkspace(user);
  const client = await createClient();
  const local = readWorkspace(user.orgId);
  let { data: org, error } = await client
    .from("organizations")
    .select("agents_initialized,demo_plan")
    .eq("id", user.orgId)
    .single();
  if (error || !org) throw new Error("Could not load workspace configuration.");
  if (!org.agents_initialized && user.role === "owner") {
    const { error } = await client.rpc("initialize_agents", {
      p_organization_id: user.orgId,
      p_agents: local.agents,
      p_plan: local.plan,
    });
    if (error) agentError(error);
    const updated = await client
      .from("organizations")
      .select("agents_initialized,demo_plan")
      .eq("id", user.orgId)
      .single();
    if (updated.error || !updated.data)
      throw new Error("Could not load workspace configuration.");
    org = updated.data;
  }
  const agents = await listAgents(client, user.orgId);
  transaction(() => {
    const state = readWorkspace(user.orgId);
    state.agents = agents;
    state.plan = org!.demo_plan;
    saveWorkspace(user.orgId, state);
  });
  return readWorkspace(user.orgId);
}
