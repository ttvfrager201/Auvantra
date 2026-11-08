import { stableToolKey } from "./chat-tool-cache";
import type { SavedObservation } from "./workflows/receipts";
export type PageState = { hasMore: boolean; tokens: string[]; paths: string[] };
/** Inspect continuation metadata without copying the dataset into the model prompt. */
export function pageState(data: unknown): PageState {
  const result: PageState = { hasMore: false, tokens: [], paths: [] };
  const walk = (value: unknown, path: string, depth: number) => {
    if (!value || typeof value !== "object" || depth > 8) return;
    if (Array.isArray(value)) return; // A record's own 'next' property is not page metadata.
    for (const [key, item] of Object.entries(value).slice(0, 100)) {
      const normalized = key.replace(/[_@.]/g, "").toLowerCase();
      if (["hasmore", "hasnextpage"].includes(normalized) && item === true) {
        result.hasMore = true;
        result.paths.push(`${path}.${key}`);
      }
      if (
        /^(?:nextpagetoken|nexttoken|nextcursor|nextpage|nextlink|odatanextlink)$/.test(
          normalized,
        ) &&
        (typeof item === "string" || typeof item === "number") &&
        String(item).trim()
      ) {
        result.hasMore = true;
        result.tokens.push(String(item));
        result.paths.push(`${path}.${key}`);
      }
      if (
        normalized === "next" &&
        /(paging|pagination|links)$/.test(path) &&
        typeof item === "string" &&
        item.trim()
      ) {
        result.hasMore = true;
        result.tokens.push(item);
        result.paths.push(`${path}.${key}`);
      }
      if (normalized === "endcursor" && typeof item === "string" && item)
        result.tokens.push(item);
      if (item && typeof item === "object")
        walk(item, `${path}.${key}`, depth + 1);
    }
  };
  walk(data, "data", 0);
  return result;
}
const pagingKey =
  /^(?:page|page_number|pageNumber|page_token|pageToken|cursor|after|before|offset|limit|page_size|pageSize|max_results|maxResults)$/;
function queryIdentity(args: unknown): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args;
  return Object.fromEntries(
    Object.entries(args)
      .filter(([key]) => !pagingKey.test(key))
      .map(([key, value]) => [
        key,
        /^(pagination|paging|pageInfo)$/.test(key)
          ? queryIdentity(value)
          : value,
      ]),
  );
}
export function paginationEvidenceError(
  objective: string,
  observations: SavedObservation[],
) {
  if (
    !/\ball\b|\bevery\b|\bentire\b|\bwhole\b|\btotal\b|\bsum\b|\baggregate\b|\brevenue\b|\bsales?\b|\bpayments?\b|\btransactions?\b|\bcount\b|how many/i.test(
      objective,
    )
  )
    return;
  const queries = new Map<
    string,
    {
      position: number | undefined;
      page: PageState;
      truncated: boolean;
      tool: string | undefined;
      args: unknown;
    }
  >();
  for (const s of observations) {
    if (s.action?.write !== false || s.output?.successful !== true) continue;
    const key = stableToolKey([
      s.action.toolkit,
      s.action.accountId,
      s.action.tool,
      queryIdentity(s.action.args),
    ]);
    const previous = queries.get(key);
    const values = (v: unknown): unknown[] =>
      v && typeof v === "object" ? Object.values(v).flatMap(values) : [v];
    if (
      previous?.page.hasMore &&
      previous.page.tokens.length &&
      !previous.page.tokens.some((t) =>
        values(s.action?.args).some((v) => String(v) === t),
      )
    )
      continue;
    queries.set(key, {
      args: s.action.args,
      position: s.position,
      page: pageState(s.output.data),
      truncated: s.output.truncated === true,
      tool: s.action.tool,
    });
  }
  const unfinished = [...queries.values()].filter(
    (q) => q.page.hasMore || q.truncated,
  );
  if (unfinished.length)
    return (
      "Collection coverage is incomplete: pagination or truncated data remains in " +
      unfinished
        .map((q) => `${q.tool || "read"} at step ${q.position ?? "unknown"}`)
        .join(", ") +
      ". Retrieve bounded remaining pages for the same query before claiming a full count, total or complete collection."
    );
}

/** A fresh complete read of the same query can replace a truncated attempt.
 * An unrelated read or a different account never clears that source warning. */
export function unresolvedTruncatedReads(observations: SavedObservation[]) {
  const queries = new Map<string, SavedObservation>();
  for (const s of observations) {
    if (s.action?.write !== false || s.output?.successful !== true) continue;
    const key = stableToolKey([
      s.action.toolkit,
      s.action.accountId,
      s.action.tool,
      queryIdentity(s.action.args),
    ]);
    queries.set(key, s);
  }
  return [...queries.values()].filter((s) => s.output?.truncated === true);
}
