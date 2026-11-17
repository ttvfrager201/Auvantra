/** Shared intent and evidence rules used by chat, workflows and autonomous jobs. */
export type CapabilityTool = {
  slug: string;
  name?: string;
  description?: string;
  toolkit?: string | { slug?: string };
};
export function needsSheetValues(objective: string) {
  return (
    /google\s*sheet|spreadsheet|docs\.google\.com\/spreadsheets|worksheet/i.test(
      objective,
    ) && !/^(?:download|export|share|rename|move)\b/i.test(objective.trim())
  );
}
export function isSheetValueReader(tool: CapabilityTool) {
  const identity = `${typeof tool.toolkit === "string" ? tool.toolkit : tool.toolkit?.slug || ""} ${tool.slug} ${tool.name || ""}`;
  const text = `${identity} ${tool.description || ""}`;
  return (
    !/validation|rules?|metadata|schema|charts?|conditional/i.test(identity) &&
    /sheet|spreadsheet/i.test(identity) &&
    /\b(read|get|fetch|retrieve|batch|getrange)\b/i.test(
      identity.replaceAll("_", " "),
    ) &&
    /cell.?value|\bvalues\b|\brows\b|\bcell data\b/i.test(
      text.replaceAll("_", " "),
    ) &&
    !/\b(update|write|append|create|delete|clear|format|download|export)\b/i.test(
      identity.replaceAll("_", " "),
    )
  );
}
export function capabilityScore(tool: CapabilityTool, objective: string) {
  let score = 0;
  if (needsSheetValues(objective)) {
    if (isSheetValueReader(tool))
      score +=
        180 +
        (/values/i.test(tool.slug) ? 30 : 0) -
        (/batch/i.test(tool.slug) ? 35 : 0);
    const identity = `${tool.slug} ${tool.name || ""}`.replaceAll("_", " ");
    if (/\b(download|export)\b/i.test(identity)) score -= 180;
    if (
      /sheet|spreadsheet/i.test(identity) &&
      /\b(get|read|list|fetch)\b/i.test(identity)
    )
      score += 35;
  }
  // Balance inquiries: distinguish invoices, payments and sales orders
  if (
    /\b(?:balances?|outstanding|amount\s+owed|receivables?|unpaid)\b/i.test(
      objective,
    )
  ) {
    const identity = `${tool.slug} ${tool.name || ""}`.replaceAll("_", " ");
    if (
      /\b(?:invoices?|payments?|receivables?|credit.?notes?|bills?)\b/i.test(
        identity,
      )
    ) {
      score += 60;
    }
    if (
      /\b(?:sales.?orders?|salesorders?|quotes?|estimates?)\b/i.test(identity)
    ) {
      score -= 60;
    }
  }
  return score;
}
export type ValuePage = {
  range: string;
  values: unknown[][];
  majorDimension?: string;
};
/** Only concrete values arrays qualify, including a successful explicit empty values array. */
export function sheetValuePages(data: unknown, depth = 0): ValuePage[] {
  if (!data || typeof data !== "object" || depth > 6) return [];
  if (Array.isArray(data))
    return data.flatMap((v) => sheetValuePages(v, depth + 1));
  const r = data as Record<string, unknown>;
  if (Array.isArray(r.values) && r.values.every((v) => Array.isArray(v)))
    return [
      {
        range: typeof r.range === "string" ? r.range : "",
        values: r.values,
        majorDimension:
          typeof r.majorDimension === "string" ? r.majorDimension : undefined,
      },
    ];
  return ["data", "response", "result", "valueRanges", "value_ranges"].flatMap(
    (k) => sheetValuePages(r[k], depth + 1),
  );
}
export const sheetRetrievalRules =
  "For native spreadsheets, read cell values using a real Sheets values/range capability, never default to a Drive download. A .csv worksheet title is a tab name, not proof of a CSV file. Preserve the supplied spreadsheet ID and exact quoted tab name. Discover worksheet metadata if needed, then read A1:J4 (or the requested header/data columns) before bounded row batches of at most 25 rows; preserve multiline cells. A download URL, file ID, metadata, or grid dimensions is not row content and cannot establish emptiness. If a read lacks values, inspect its actual failure, discover another permitted value reader and continue; do not infer missing permissions or ask for pasted contacts without exhausting actual authorized content reads. Use schemas, not guessed argument names. Never repeat equivalent failed calls. For lead campaigns, produce a complete exact per-recipient subject/body review and exclusions from verified rows, preserving source row numbers. Preparing a preview does not authorize Gmail sends. Suppression verification, sender/opt-out requirements, provider limits and explicit batch approval are required before sending.";

/** Keep an explicit native source bound to the objective while preparing alternate tools. */
export function assertSheetReadScope(
  objective: string,
  args: Record<string, unknown>,
) {
  const ids: string[] = objective.match(/[A-Za-z0-9_-]{35,}/g) || [];
  const id = args.spreadsheet_id ?? args.spreadsheetId;
  if (ids.length && (typeof id !== "string" || !ids.includes(id)))
    throw new Error(
      "The proposed action has invalid app inputs: preserve the verified spreadsheet ID from the objective.",
    );
  const tabs: string[] = objective.match(/[A-Za-z0-9_-]+\.csv\b/g) || [];
  if (tabs.length && typeof args.range === "string") {
    const tab = args.range
      .split("!")[0]
      .replace(/^'|'$/g, "")
      .replaceAll("''", "'");
    if (!tabs.includes(tab))
      throw new Error(
        "The proposed action has invalid app inputs: preserve the exact verified worksheet tab, including its .csv suffix, in the cell range.",
      );
  }
}

/** Business concepts expand metadata search across toolkits; these are not app
 * mappings or invented tool names. All candidates still come from Composio. */
export function capabilitySearchText(objective: string) {
  const concepts: [RegExp, string][] = [
    [
      /\bsales?\b|\brevenue\b|made.*money/i,
      "paid payments charges transactions orders completed successful",
    ],
    [
      /what.{0,5}new|recent activity|what.{0,8}changed/i,
      "recent activity updates events changes comments updated created",
    ],
    [
      /inquir|customer.*(request|question)/i,
      "messages emails tickets conversations unread recent",
    ],
    [/\bleads?\b|\bcontacts?\b/i, "records rows contacts customers email"],
    [
      /\b(content|read|summari[sz]e)\b/i,
      "read fetch retrieve content text body values",
    ],
    [
      /\b(?:invoices?|bills?|billing|expenses?|payments?|accounting|bookkeeping|receipts?)\b/i,
      "invoices bills expenses list get fetch search details find status",
    ],
    [
      /\b(?:balances?|outstanding|amount\s+owed|receivables?|unpaid)\b/i,
      "invoices unpaid invoices payments receivables balances list get",
    ],
    [
      /\b(?:check|find|show|list|get|inspect|see|view|display|fetch|status|latest|recent)\b/i,
      "list get fetch search retrieve find view read",
    ],
    [
      /\b(?:tasks?|issues?|tickets?|boards?|items?|projects?)\b/i,
      "list get fetch search items tasks issues boards",
    ],
  ];
  return [
    objective,
    ...concepts
      .filter(([pattern]) => pattern.test(objective))
      .map(([, text]) => text),
  ].join(" ");
}
