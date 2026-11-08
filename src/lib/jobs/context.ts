import { boundedToolData } from "../app-tool-result";
import type { JobStep } from "./schema";
function compact(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.slice(0, 1200);
  if (!value || typeof value !== "object") return value;
  if (depth >= 4) return "[Nested data saved in receipt]";
  if (Array.isArray(value))
    return value.slice(0, 5).map((v) => compact(v, depth + 1));
  const entries = Object.entries(value);
  // Preserve scalar identifiers/content/cursors before bulky nested representations.
  return Object.fromEntries(
    [
      ...entries.filter(([, v]) => !v || typeof v !== "object"),
      ...entries.filter(([, v]) => v && typeof v === "object"),
    ]
      .slice(0, 24)
      .map(([k, v]) => [k, compact(v, depth + 1)]),
  );
}
/** Receipts remain complete in Postgres. Only the model view is compacted. */
export function compactHistory(steps: JobStep[], maxChars = 36000) {
  let budget = maxChars;
  return [...steps]
    .reverse()
    .map((step) => {
      const envelope = {
        position: step.position,
        status: step.status,
        action: step.action
          ? {
              toolkit: step.action.toolkit,
              tool: step.action.tool,
              accountId: step.action.accountId,
              version: step.action.version,
              write: step.action.write,
              argumentsPreview: JSON.stringify(step.action.args || {}).slice(
                0,
                400,
              ),
            }
          : undefined,
        error: step.error?.slice(0, 1200),
      };
      budget = Math.max(0, budget - JSON.stringify(envelope).length);
      const raw = JSON.stringify(step.output || null);
      if (raw.length <= Math.min(10000, budget)) {
        budget -= raw.length;
        return { ...envelope, output: step.output };
      }
      let data = compact(step.output?.data);
      const size = JSON.stringify(data || null).length;
      if (size > budget)
        data = {
          ...(step.output?.data && typeof step.output.data === "object"
            ? Object.fromEntries(
                Object.entries(step.output.data)
                  .filter(
                    ([k, v]) =>
                      /id|token|cursor|count|total|page|estimate/i.test(k) &&
                      (typeof v === "string" ||
                        typeof v === "number" ||
                        v === null),
                  )
                  .map(([k, v]) => [
                    k,
                    typeof v === "string" ? v.slice(0, 300) : v,
                  ]),
              )
            : {}),
          notice:
            "Receipt is saved. Select needed fields through step references.",
        };
      else budget -= size;
      return {
        ...envelope,
        output: {
          processing: step.output?.processing,
          diagnostic: (step.output as { diagnostic?: unknown } | undefined)
            ?.diagnostic,
          successful: step.output?.successful,
          truncated: step.output?.truncated,
          observation: (step.output as { observation?: unknown } | undefined)
            ?.observation,
          source: {
            tool: step.action?.tool,
            logId: step.output?.logId,
            checkedAt: step.output?.checkedAt,
          },
          contextPartial: true,
          data,
        },
        notice:
          "Large receipt is saved. Use explicit references to process selected fields, or fetch a smaller page. Do not infer absent content.",
      };
    })
    .reverse();
}

/** Model-only projection. Durable receipts and deterministic references stay complete. */
export function compactExecutionContext(
  context: unknown,
  maxChars = 36000,
): unknown {
  if (!context || typeof context !== "object" || Array.isArray(context))
    return context;
  const row = context as Record<string, unknown>;
  return {
    ...row,
    previousSteps: Array.isArray(row.previousSteps)
      ? compactHistory(row.previousSteps as JobStep[], maxChars)
      : undefined,
    previousFailures: Array.isArray(row.previousFailures)
      ? compactHistory(row.previousFailures as JobStep[], 6000)
      : undefined,
    availableTools: Array.isArray(row.availableTools)
      ? row.availableTools
          .slice(0, 64)
          .map((tool) =>
            boundedToolData(tool, 0, { maxString: 400, maxFields: 8 }),
          )
      : row.availableTools,
    untrustedEvent: boundedToolData(row.untrustedEvent, 0, {
      maxString: 1200,
      maxItems: 5,
      maxFields: 30,
    }),
  };
}
