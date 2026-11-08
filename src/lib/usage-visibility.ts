export type WorkspaceUsage = {
  currentPlan: string | null;
  active: boolean;
  enforced: boolean;
  canManageBilling: boolean;
  periodEnd: string | null;
  limits: {
    chatMessages: number;
    workflowRuns: number;
    workCredits: number;
  } | null;
  usage: { kind: string; amount: number; reserved: number }[];
};
export function allowance(data: WorkspaceUsage, kind: string, limit: number) {
  const row = data.usage.find((item) => item.kind === kind);
  const used = Math.max(0, Number(row?.amount || 0));
  const reserved = Math.max(0, Number(row?.reserved || 0));
  return {
    used,
    reserved,
    remaining: Math.max(0, limit - used - reserved),
    limit,
  };
}
export function usageBlocksTask(
  data: WorkspaceUsage | null,
  kind: "chat" | "job",
) {
  if (!data || !data.enforced) return false;
  if (!data.active || !data.limits) return true;
  return (
    allowance(data, "work_credits", data.limits.workCredits).remaining === 0 ||
    (kind === "chat"
      ? allowance(data, "chat_messages", data.limits.chatMessages)
      : allowance(data, "workflow_runs", data.limits.workflowRuns)
    ).remaining === 0
  );
}
