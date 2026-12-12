import { setWorkflowResources } from "../workflow-entitlements";
import { definitionSchema } from "./schema";
import { requireSafeIntent } from "../intent-gate";
import "server-only";
import { AppError } from "../security";
import type { Viewer } from "../types";
import { createClient } from "../supabase/server";
import { composioUserId, getComposio } from "../composio";
import { workflowStore, proposeWorkflow, workerDatabase } from "./services";
import { meterWorkspace } from "../billing";
/** Chat can draft or enqueue; activation and exact-action approval remain human UI actions. */
export async function chatWorkflow(
  user: Viewer,
  turn: { conversationId: string; requestId: string } | undefined,
  input: {
    operation: "list" | "run" | "propose";
    workflowId?: string;
    prompt?: string;
  },
  signal: AbortSignal,
) {
  if (!turn || user.role !== "owner")
    throw new AppError("Only a workspace owner can manage workflows.", 403);
  const client = await createClient();
  const { data, error } = await client
    .from("chat_conversations")
    .select("agent_id,pending_request")
    .eq("organization_id", user.orgId)
    .eq("user_id", user.id)
    .eq("id", turn.conversationId)
    .single();
  if (error || !data || data.pending_request !== turn.requestId)
    throw new AppError("The chat request is no longer active.", 409);
  signal.throwIfAborted();
  const employee = data.agent_id;
  const store = workflowStore();
  if (input.operation === "list")
    return {
      workflows: store
        .list(user)
        .filter((w) => w.employee_id === employee)
        .map((w) => ({
          id: w.id,
          name: w.name,
          status: w.status,
          reviewUrl: "/dashboard/workflows",
        })),
    };
  if (input.operation === "run") {
    const w = store.get(user, input.workflowId || "");
    if (w.employee_id !== employee)
      throw new AppError("This workflow belongs to a different employee.", 403);
    if (w.status !== "active")
      throw new AppError("Activate this workflow before running it.", 409);
    await requireSafeIntent(w.definition, signal);
    await setWorkflowResources(
      workerDatabase(),
      user,
      w.id,
      definitionSchema.parse(JSON.parse(w.definition)),
      true,
    );
    await meterWorkspace(
      workerDatabase(),
      user,
      "workflow_runs",
      `run:${w.id}:chat:${turn.requestId}`,
    );
    const run = store.enqueue(user, w.id, "chat:" + turn.requestId);
    return {
      runId: run.id,
      status: run.status,
      message: "Queued for the durable worker. Execution has not completed.",
      reviewUrl: "/dashboard/workflows",
    };
  }
  if (!input.prompt) throw new AppError("Describe the workflow first.");
  await requireSafeIntent(input.prompt, signal);
  const accounts = await getComposio().connectedAccounts.list({
    userIds: [composioUserId(user)],
    statuses: ["ACTIVE"],
    accountType: "PRIVATE",
    limit: 100,
  });
  const definition = await proposeWorkflow(
    input.prompt,
    employee,
    accounts.items.filter((a) => !a.isDisabled).map((a) => a.toolkit.slug),
    signal,
    undefined,
    user,
  );
  definition.accounts = [
    ...new Set(definition.steps.map((s) => s.toolkit)),
  ].map((toolkit) => {
    const matches = accounts.items.filter(
      (a) => a.toolkit.slug === toolkit && !a.isDisabled,
    );
    if (matches.length !== 1)
      throw new AppError(
        "Connect exactly one active account for " + toolkit + ".",
        409,
      );
    return { toolkit, accountId: matches[0].id };
  });
  signal.throwIfAborted();
  const current = await client
    .from("chat_conversations")
    .select("pending_request,agent_id")
    .eq("organization_id", user.orgId)
    .eq("user_id", user.id)
    .eq("id", turn.conversationId)
    .single();
  if (
    current.error ||
    current.data?.pending_request !== turn.requestId ||
    current.data?.agent_id !== employee
  )
    throw new AppError("The chat request is no longer active.", 409);
  signal.throwIfAborted();
  const saved = store.save(user, definition);
  return {
    ...saved,
    definition,
    status: "draft",
    reviewUrl: "/dashboard/workflows",
    message:
      "Draft saved. The user must review and activate it in Workflows. Nothing has been scheduled or executed.",
  };
}
