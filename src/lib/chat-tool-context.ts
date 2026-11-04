import { boundedToolData } from "./app-tool-result";
function prioritize(value: unknown, depth = 0): unknown {
  if (depth > 12 || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => prioritize(v, depth + 1));
  const priority = (key: string) =>
    /^(id|name|title|subject|status|financial_status|total_price|amount|currency|url|.*_id|.*[Cc]ursor|.*[Tt]oken|.*[Cc]ount|.*[Tt]otal|created.*|updated.*|modified.*|.*[Aa]t|.*[Tt]ime)$/.test(
      key,
    )
      ? 0
      : 1;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => priority(a) - priority(b))
      .map(([k, v]) => [k, prioritize(v, depth + 1)]),
  );
}
/** Working evidence is separate from UI presentation and never claims completeness after reduction. */
export function compactChatEvidence(
  result: Record<string, unknown>,
): Record<string, unknown> {
  const { presentation: _presentation, logId: _logId, ...evidence } = result;
  let partial = false;
  let compact = boundedToolData(prioritize(evidence), 0, {
    maxString: 1200,
    maxItems: 8,
    maxFields: 35,
    maxDepth: 10,
    onTruncate: () => {
      partial = true;
    },
  });
  if (JSON.stringify(compact).length > 12000)
    compact = boundedToolData(compact, 0, {
      maxString: 300,
      maxItems: 5,
      maxFields: 25,
      onTruncate: () => {
        partial = true;
      },
    });
  return {
    ...(compact as Record<string, unknown>),
    ...(partial
      ? {
          contextPartial: true,
          contextNotice:
            "Working evidence is bounded. Omitted records are unknown, not unchanged. Retrieve a narrower page if needed.",
        }
      : {}),
  };
}
