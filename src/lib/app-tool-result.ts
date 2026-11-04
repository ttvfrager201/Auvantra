import {
  capabilityScore,
  capabilitySearchText,
} from "./retrieval-capabilities";
/** Keep provider data structured while bounding strings, collections and nesting. */
type DataLimits = {
  maxString?: number;
  maxDepth?: number;
  maxItems?: number;
  maxFields?: number;
  onTruncate?: () => void;
};
export function boundedToolData(
  value: unknown,
  depth = 0,
  limits: DataLimits = {},
): unknown {
  const {
    maxString = 6000,
    maxDepth = 8,
    maxItems = 25,
    maxFields = 80,
    onTruncate,
  } = limits;
  if (depth > maxDepth) {
    onTruncate?.();
    return "[Nested data omitted]";
  }
  if (typeof value === "string") {
    if (value.length <= maxString) return value;
    // Never turn a shortened URL into an apparently verified resource link.
    if (/^https?:\/\/\S+$/.test(value) && value.length <= 2048) return value;
    onTruncate?.();
    return /^https?:\/\/\S+$/.test(value)
      ? "[Link omitted]"
      : value.slice(0, maxString) + " [truncated]";
  }
  if (Array.isArray(value)) {
    if (value.length > maxItems) onTruncate?.();
    return value
      .slice(0, maxItems)
      .map((item) => boundedToolData(item, depth + 1, limits));
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(
      ([key]) =>
        !/^(access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|client[_-]?secret|password|credentials)$/i.test(
          key,
        ),
    );
    if (entries.length > maxFields) onTruncate?.();
    return Object.fromEntries(
      entries
        .slice(0, maxFields)
        .map(([key, item]) => [key, boundedToolData(item, depth + 1, limits)]),
    );
  }
  return value;
}
export function toolResultPayload(result: {
  data?: unknown;
  successful: boolean;
  error?: unknown;
  logId?: string;
}) {
  let truncated = false;
  const onTruncate = () => {
    truncated = true;
  };
  let data = boundedToolData(result.data, 0, { onTruncate });
  // Reduce text before record counts. Every retained record remains valid JSON.
  for (const limits of [
    { maxString: 1200 },
    { maxString: 400 },
    { maxString: 160, maxItems: 10, maxFields: 40 },
    { maxString: 80, maxItems: 5, maxFields: 16 },
    { maxString: 80, maxItems: 1, maxFields: 8 },
  ]) {
    if ((JSON.stringify(data) || "null").length <= 18000) break;
    truncated = true;
    data = boundedToolData(result.data, 0, { ...limits, onTruncate });
  }
  if ((JSON.stringify(data) || "null").length > 18000) {
    data = null;
    truncated = true;
  }
  return {
    successful: result.successful,
    data,
    ...(truncated
      ? {
          truncated: true,
          message:
            "Showing shortened content or fewer records. Request fewer records or narrower fields for complete results.",
        }
      : {}),
    error: result.error ? String(result.error).slice(0, 700) : undefined,
    logId: result.logId,
  };
}

export function rankAppTools<
  T extends { slug: string; name: string; description?: string },
>(tools: T[], query: string): T[] {
  const normalize = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, " ")
      .split(/\s+/)
      .filter(Boolean)
      .map((word) =>
        word.length > 3 ? word.replace(/ies$/, "y").replace(/s$/, "") : word,
      );
  const terms = normalize(capabilitySearchText(query)).filter(
    (word) =>
      !["a", "an", "the", "my", "to", "for", "of", "and"].includes(word),
  );
  const verb = terms.find((word) =>
    [
      "list",
      "get",
      "fetch",
      "search",
      "create",
      "send",
      "update",
      "delete",
    ].includes(word),
  );
  return tools
    .map((tool, index) => {
      const name = normalize(tool.name);
      const slug = normalize(tool.slug);
      const description = normalize(tool.description || "");
      const score =
        terms.reduce(
          (score, term) =>
            score +
            (name.includes(term)
              ? 14
              : slug.includes(term)
                ? 10
                : description.includes(term)
                  ? 1
                  : 0),
          0,
        ) +
        (verb && name[0] === verb ? 12 : 0) +
        capabilityScore(tool, query);
      return { tool, index, score };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ tool }) => tool);
}
