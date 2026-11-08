import { field } from "./schema";

export type WorkflowContext = {
  executionKind?: "ai_job";
  previousFailures?: unknown;
  recovery?: import("../recovery-context").RecoveryHint[];
  workflowId: string;
  runId: string;
  version: number;
  instructions: string[];
  previousSteps: { position: number; action?: unknown; output: unknown }[];
  untrustedEvent: unknown;
};

/** Exact references preserve arrays, numbers and objects; no string interpolation or eval. */
export function resolveReferences(
  value: unknown,
  context: WorkflowContext,
  position: number,
): unknown {
  if (Array.isArray(value))
    return value.map((v) => resolveReferences(v, context, position));
  if (!value || typeof value !== "object") return value;
  const row = value as Record<string, unknown>;
  if (Object.hasOwn(row, "$ref")) {
    if (Object.keys(row).length !== 1 || typeof row.$ref !== "string")
      throw new Error("A data reference must contain only a string $ref.");
    const match = /^(event|steps\.(\d+))(?:\.(.*))?$/.exec(row.$ref);
    if (!match) throw new Error(`Invalid data reference: ${row.$ref}`);
    const index = match[2] === undefined ? undefined : Number(match[2]);
    if (index !== undefined && index >= position)
      throw new Error("Data references must target earlier steps.");
    const source =
      index === undefined
        ? context.untrustedEvent
        : context.previousSteps.find((s) => s.position === index)?.output;
    if (
      match[3]
        ?.split(".")
        .some((k) => ["__proto__", "prototype", "constructor"].includes(k))
    )
      throw new Error("Unsafe data reference path.");
    if (index !== undefined && source && typeof source === "object") {
      const receipt = source as { successful?: boolean; truncated?: boolean };
      if (receipt.successful !== true)
        throw new Error("Missing verified source data: " + row.$ref);
      if (
        receipt.truncated &&
        !/(?:cursor|token|nextPage|next_page)/i.test(match[3] || "")
      )
        throw new Error(
          "Source data is truncated. Fetch a bounded complete page before processing or acting.",
        );
    }
    const result = match[3] ? field(source, match[3]) : source;
    if (result === undefined)
      throw new Error(`Missing source data: ${row.$ref}`);
    return structuredClone(result);
  }
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [
      k,
      resolveReferences(v, context, position),
    ]),
  );
}
