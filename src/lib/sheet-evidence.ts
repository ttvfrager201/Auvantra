import {
  isSheetValueReader,
  sheetValuePages,
  type ValuePage,
} from "./retrieval-capabilities";
import { prepareLeadPreview } from "./lead-preview";
import type { SavedObservation } from "./workflows/receipts";
/** Read identity is server-owned; presentation and processing outputs never prove a values read. */
export function verifiedSheetPages(observations: SavedObservation[]) {
  return observations.flatMap(({ position, action, output }) => {
    if (
      action?.write !== false ||
      output?.successful !== true ||
      output.truncated ||
      !action.tool ||
      !isSheetValueReader({
        slug: action.tool,
        toolkit: action.toolkit,
        description: "cell values",
      })
    )
      return [];
    const evidence = output.evidence;
    if (
      evidence &&
      (evidence.action !== action.tool ||
        evidence.accountId !== action.accountId ||
        evidence.integration !== action.toolkit ||
        evidence.version !== action.version ||
        evidence.write !== false)
    )
      return [];
    const spreadsheetId =
      action.args?.spreadsheet_id ?? action.args?.spreadsheetId;
    if (typeof spreadsheetId !== "string") return [];
    return sheetValuePages(output.data).map((page) => ({
      position,
      spreadsheetId,
      accountId: action.accountId,
      page,
      logId: output.logId,
    }));
  });
}
export function campaignFromObservations(observations: SavedObservation[]) {
  const reads = verifiedSheetPages(observations).flatMap((read) => {
    const match = read.page.range.match(
      /^(.*)!\$?A\$?(\d+):\$?([A-Z]+)\$?(\d+)$/i,
    );
    if (!match) return [];
    const column = [...match[3].toUpperCase()].reduce(
      (n, c) => n * 26 + c.charCodeAt(0) - 64,
      0,
    );
    if (column < 10) return [];
    const tab = match[1].replace(/^'|'$/g, "").replaceAll("''", "'");
    return [
      {
        ...read,
        page: {
          ...read.page,
          range: `'${tab.replaceAll("'", "''")}'!A${match[2]}:J${match[4]}`,
          values: read.page.values.map((row) => row.slice(0, 10)),
        },
      },
    ];
  });
  const first = reads.find((r) => /!\$?A\$?1:\$?J\$?\d+$/i.test(r.page.range));
  if (!first) return undefined;
  const tab = first.page.range
    .split("!")[0]
    .replace(/^'|'$/g, "")
    .replaceAll("''", "'");
  let gridRowCount: number | undefined;
  for (const { action, output } of observations) {
    if (
      action?.write !== false ||
      action.accountId !== first.accountId ||
      output?.successful !== true ||
      output.truncated ||
      (action.args?.spreadsheet_id ?? action.args?.spreadsheetId) !==
        first.spreadsheetId
    )
      continue;
    const d = output.data as
      | {
          sheets?: {
            properties?: {
              title?: string;
              gridProperties?: { rowCount?: number };
            };
          }[];
        }
      | undefined;
    const found = d?.sheets?.find((s) => s.properties?.title === tab)
      ?.properties?.gridProperties?.rowCount;
    if (typeof found === "number") gridRowCount = found;
  }
  if (!gridRowCount) return undefined;
  const pages: ValuePage[] = reads
    .filter(
      (r) =>
        r.spreadsheetId === first.spreadsheetId &&
        r.accountId === first.accountId &&
        r.page.range.startsWith(first.page.range.split("!")[0] + "!"),
    )
    .map((r) => r.page);
  try {
    return prepareLeadPreview({
      spreadsheetId: first.spreadsheetId,
      sheetName: tab,
      pages,
      gridRowCount,
    });
  } catch {
    return undefined;
  }
}
