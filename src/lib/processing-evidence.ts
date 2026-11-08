import type { SavedObservation } from "./workflows/receipts";
export function referencedSourcePositions(input: unknown): number[] {
  const found = new Set<number>();
  const walk = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    const row = value as Record<string, unknown>;
    if (typeof row.$ref === "string") {
      const match = /^steps\.(\d+)(?:\.|$)/.exec(row.$ref);
      if (match) found.add(Number(match[1]));
    }
    Object.values(row).forEach(walk);
  };
  walk(input);
  return [...found].sort((a, b) => a - b);
}
/** Derived calculations may support an objective only through verified earlier receipts. */
export function verifiedCompletionPositions(observations: SavedObservation[]) {
  const valid = new Set<number>();
  for (const row of [...observations].sort(
    (a, b) => (a.position ?? -1) - (b.position ?? -1),
  )) {
    if (
      row.position === undefined ||
      row.output?.successful !== true ||
      row.output.truncated
    )
      continue;
    const sources = row.output.processing?.sourcePositions;
    if (
      row.action ||
      (sources?.length &&
        sources.every(
          (position) => position < row.position! && valid.has(position),
        ))
    )
      valid.add(row.position);
  }
  return valid;
}
