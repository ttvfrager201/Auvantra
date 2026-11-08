import type { SavedObservation } from "./workflows/receipts";
export const alternativeReviewMarker =
  "Review other authorized capabilities before stopping";
/** One bounded second look at a planner's unsupported claim, never an access override. */
export function reconsiderBlocked(
  summary: string,
  tools: unknown,
  history: (SavedObservation & { error?: string })[],
) {
  if (!Array.isArray(tools) || !tools.length) return;
  // Missing user choices cannot be repaired by another tool-discovery round.
  if (
    /(?:which|specify|confirm|provide|choose|clarify|tell me).{0,60}\b(?:board|workspace|identit(?:y|ies)|email address|access level|user accounts?|record type)\b|\b(?:board|workspace) (?:name|id) (?:is )?(?:missing|required)/i.test(
      summary,
    )
  )
    return;

  if (
    history.some(
      (s) =>
        s.error?.includes(alternativeReviewMarker) ||
        s.output?.diagnostic?.message.includes(alternativeReviewMarker),
    )
  )
    return;
  if (
    history.some((s) =>
      ["permission", "reconnection"].includes(s.output?.diagnostic?.kind || ""),
    )
  )
    return;
  return `${alternativeReviewMarker}. The proposed blocker was: ${summary.slice(0, 1000)}. Inspect the available operations and their actual schemas, retrieve missing source information if possible, and preserve the original objective. If customer input or an unsupported capability genuinely prevents progress, report that blocker without guessing.`;
}
