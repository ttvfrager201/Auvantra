import { createHash } from "node:crypto";
import {
  campaignFromObservations,
  verifiedSheetPages,
} from "../sheet-evidence";
import {
  isSheetValueReader,
  type CapabilityTool,
} from "../retrieval-capabilities";
import type { SavedObservation } from "../workflows/receipts";
import type { Step, Action } from "../workflows/schema";
export const campaignReviewTool = "AGENTOS_REVIEW_CAMPAIGN_PREVIEW";
export function campaignReadStep(
  objective: string,
  employeeId: string,
  history: SavedObservation[],
  tools: CapabilityTool[],
): Step | undefined {
  const preview = campaignFromObservations(history);
  if (preview?.complete) return;
  const reads = verifiedSheetPages(history);
  const needsMetadata = reads.length > 0 && !preview;
  const missingRange = preview?.missingRanges[0];
  const batchReader =
    missingRange && missingRange.end - missingRange.start >= 100
      ? tools.find((t) => isSheetValueReader(t) && /batch/i.test(t.slug))
      : undefined;
  const tool =
    batchReader ||
    tools.find((t) =>
      needsMetadata
        ? /spreadsheet.*(?:info|metadata)|metadata.*spreadsheet/i.test(
            `${t.slug.replaceAll("_", " ")} ${t.name} ${t.description}`,
          ) && !/data.filter|validation|rule|table|chart|format/i.test(t.slug)
        : isSheetValueReader(t),
    );
  const toolkit =
    typeof tool?.toolkit === "string" ? tool.toolkit : tool?.toolkit?.slug;
  if (!tool || !toolkit) return;
  const source = reads[0];
  const missing = preview?.missingRanges[0];
  const scope =
    missing && preview
      ? `Read exactly these bounded ranges from spreadsheet ${preview.spreadsheetId}: ${JSON.stringify(
          Array.from(
            { length: batchReader ? 3 : 1 },
            (_, i) => missing.start + i * 100,
          )
            .filter((start) => start <= missing.end)
            .map(
              (start) =>
                `'${preview.sheetName.replaceAll("'", "''")}'!A${start}:J${Math.min(start + 99, missing.end)}`,
            ),
        )}. Return row-major values; preserve multiline text. Each range is at most 100 rows. Use the selected schema's actual range-list or single-range parameter.`
      : needsMetadata
        ? `Read spreadsheet ${source.spreadsheetId} metadata only, including worksheet titles, sheet IDs and grid row/column counts. Exclude grid cell data.`
        : "Discover the exact worksheet if needed, then read only its header and first three data rows, columns A:J. A .csv suffix can be a worksheet tab name.";
  return {
    name: needsMetadata
      ? "Verify worksheet bounds"
      : "Read campaign source rows",
    employeeId,
    toolkit,
    tool: tool.slug,
    instruction: `${objective}\nSOURCE RETRIEVAL ONLY. ${scope} Use the selected tool's exact schema. Do not send, draft, rewrite or summarize emails. This step has one arguments object, never an array.`,
    arguments: {},
    approval: false,
  };
}
export function campaignReviewAction(
  preview: NonNullable<ReturnType<typeof campaignFromObservations>>,
  accountId: string,
): Action {
  const manifestHash = createHash("sha256")
    .update(
      JSON.stringify({
        spreadsheetId: preview.spreadsheetId,
        sheetName: preview.sheetName,
        records: preview.records,
      }),
    )
    .digest("hex");
  return {
    tool: campaignReviewTool,
    version: "1",
    toolkit: "googlesheets",
    accountId,
    write: false,
    approval: true,
    args: {
      spreadsheetId: preview.spreadsheetId,
      worksheet: preview.sheetName,
      recipients: preview.counts.valid,
      excluded: preview.counts.excluded,
      manifestHash,
      purpose:
        "Confirm this exact campaign preview. This does not send emails or authorize delivery.",
      deliveryChecks: preview.blockers,
    },
  };
}
