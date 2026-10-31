import { definitionSchema } from "../workflows/schema";
import type { JobInput } from "./schema";
/** Objective and permitted connections are the plan boundary, not a hand-built sequence. */
export function jobDefinition(
  input: JobInput,
  accounts: { toolkit: string; accountId: string; name: string }[],
) {
  return definitionSchema.parse({
    name: input.objective.slice(0, 100),
    execution: "agent",
    employeeId: input.employeeId,
    trigger: input.timing === "event" ? "event" : "manual",
    approvalMode: input.mode === "review" ? "manual" : "automatic",
    authorization:
      input.mode === "autopilot"
        ? { confirmed: true, scopes: input.scopes }
        : undefined,
    purpose: input.objective,
    originalObjective: input.objective,
    instructions: [
      ...(input.timing === "event"
        ? [
            "Use the verified event payload to identify the new or changed resource. Do not backfill unrelated historical records unless the objective explicitly requests a backfill.",
          ]
        : []),
      "Prepare the final requested external action in memory for review. Avoid intermediary external writes such as remote drafts or placeholder records unless the user explicitly requested them. Use verified source content and preserve source identifiers. If a tool result is oversized, fetch a narrower page or individual record before acting.",
    ],
    accounts: accounts.map((a) => ({
      toolkit: a.toolkit,
      accountId: a.accountId,
    })),
    limits: {
      ...input.limits,
      externalActions: input.limits.externalActions ?? 10,
    },
    steps: accounts.map((a) => ({
      name: `Use ${a.name} as needed`,
      employeeId: input.employeeId,
      toolkit: a.toolkit,
      instruction: input.objective,
    })),
    retries: 3,
  });
}
