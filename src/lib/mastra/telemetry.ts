import { createHash } from "node:crypto";
export function agentLog(
  identity: { workspaceId: string; executionId: string } | undefined,
  event: {
    status: "running" | "completed" | "blocked" | "failed" | "deferred";
    durationMs: number;
    model?: string;
    tool?: string;
    successful?: boolean;
    retryCount?: number;
    failureCategory?: string;
  },
) {
  const label = (value?: string) =>
    value && /^[a-zA-Z0-9_.:/-]{1,160}$/.test(value) ? value : undefined;
  console.info(
    "agent_execution",
    JSON.stringify({
      engine: "mastra-1.83.0/auvantra-v3",
      workspace: identity
        ? createHash("sha256")
            .update(identity.workspaceId)
            .digest("hex")
            .slice(0, 16)
        : undefined,
      executionId: identity
        ? createHash("sha256")
            .update(identity.executionId)
            .digest("hex")
            .slice(0, 24)
        : undefined,
      status: event.status,
      durationMs: Math.max(0, event.durationMs),
      model: label(event.model),
      tool: label(event.tool),
      successful: event.successful,
      retryCount: event.retryCount,
      failureCategory: label(event.failureCategory),
    }),
  );
}
