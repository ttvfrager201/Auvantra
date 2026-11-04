import { test } from "node:test";
import assert from "node:assert/strict";
import { rankAppTools } from "../src/lib/app-tool-result";
import {
  assertSheetReadScope,
  isSheetValueReader,
  needsSheetValues,
  sheetValuePages,
} from "../src/lib/retrieval-capabilities";
import { needsToolApproval } from "../src/lib/tool-approval";
import { prepareLeadPreview } from "../src/lib/lead-preview";
import {
  campaignFromObservations,
  verifiedSheetPages,
} from "../src/lib/sheet-evidence";
import { normalizeToolResult } from "../src/lib/tool-result";
import {
  completionEvidenceError,
  needsEmailContents,
} from "../src/lib/workflows/evidence";
import { jobDefinition } from "../src/lib/jobs/definition";
import { jobInput } from "../src/lib/jobs/schema";
const sheet = "outreach_leads_1355.csv";
const spreadsheet = "1_cPw-3sozC1NiTJFXXW2H7hUI4vBEmLdKbY--rPxmk4";
const headers = [
  "Business",
  "Public Email",
  "Website",
  "Personalized Idea",
  "Status",
  "Email Subject",
  "Email Body",
  "Source",
  "Date Added",
  "Industry",
];
const body =
  'Hi team,\n\nPersonal idea.\n\nAhmed\nReply "unsubscribe" to opt out.';
const lead = (
  email = "lead@example.com",
  status = "Public website email; not deliverability tested",
) => [
  "Business",
  email,
  "https://example.com",
  "Idea",
  status,
  "Subject",
  body,
  "Website",
  "",
  "HVAC",
];
const page = (values: unknown[][], start = 1, end = values.length) => ({
  range: `'${sheet}'!A${start}:J${end}`,
  values,
  majorDimension: "ROWS",
});
const valueTool = {
  slug: "GOOGLESHEETS_VALUES_GET",
  name: "Get spreadsheet values",
  description:
    "Returns a range of values from a spreadsheet. Read data from specific cells.",
  toolkit: "googlesheets",
};

test("native sheet contents prefer cell values over Drive downloads regardless of CSV tab suffix", () => {
  const query = `Find personalized lead emails in my Google Sheet ${spreadsheet}, tab ${sheet}, prepare for Gmail`;
  const tools = [
    {
      slug: "GOOGLEDRIVE_DOWNLOAD_FILE",
      name: "Download file",
      description: "Download personalized lead emails Google Sheet for Gmail",
    },
    { slug: "GOOGLESHEETS_GET_SHEET_NAMES", name: "Get sheet names" },
    valueTool,
  ];
  assert.equal(needsSheetValues(query), true);
  assert.equal(rankAppTools(tools, query)[0].slug, valueTool.slug);
  assert.equal(isSheetValueReader(valueTool), true);
  assert.equal(needsToolApproval(valueTool.slug), false);
  for (const slug of [
    "APP_VALUES_UPDATE",
    "APP_DELETE_AND_GET",
    "APP_HTTP_GET",
    "APP_API_GET",
    "APP_RUN_GET",
    "GMAIL_SEND_EMAIL",
  ])
    assert.equal(needsToolApproval(slug), true, slug);
  assert.equal(needsSheetValues("Export spreadsheet as CSV"), false);
});
test("metadata, external download and scalar values cannot be read or empty-row evidence", () => {
  for (const data of [
    { sheets: [{ properties: { title: sheet } }] },
    { downloaded_file_content: "https://example.com/file" },
    { values: "unparsed" },
  ])
    assert.deepEqual(sheetValuePages(data), []);
  assert.equal(
    sheetValuePages({ data: { range: `${sheet}!A1:J4`, values: [] } }).length,
    1,
  );
});
test("preview preserves exact multiline subject/body and source row numbers with omitted trailing cells", () => {
  const preview = prepareLeadPreview({
    spreadsheetId: spreadsheet,
    sheetName: sheet,
    gridRowCount: 4,
    pages: [page([headers, lead(), lead("two@example.com")], 1, 4)],
  });
  assert.equal(preview.complete, true);
  assert.equal(preview.counts.valid, 2);
  assert.equal(preview.records[0].body, body);
  assert.equal(preview.records[0].subject, "Subject");
  assert.equal(preview.records[1].row, 3);
  assert.equal(preview.records[0].dateAdded, "");
  assert.equal(preview.sendAuthorized, false);
  assert.equal(preview.suppressionChecked, false);
});
test("invalid addresses, missing fields, duplicates, opt-outs, contacted and suppressed recipients are excluded", () => {
  const missing = lead("");
  missing[5] = "";
  missing[6] = "";
  const rows = [
    headers,
    lead("bad@@email"),
    missing,
    lead("same@example.com"),
    lead("SAME@example.com", "Sent"),
    lead("opt@example.com", "Unsubscribed"),
    lead("suppressed@example.com"),
    lead("valid@example.com", "Not contacted"),
  ];
  const preview = prepareLeadPreview({
    spreadsheetId: spreadsheet,
    sheetName: sheet,
    gridRowCount: rows.length,
    pages: [page(rows)],
    suppression: ["suppressed@example.com"],
  });
  assert.equal(preview.counts.valid, 1);
  assert.equal(preview.counts.excluded, 6);
  assert.ok(preview.records[0].issues.includes("invalid_recipient"));
  assert.deepEqual(preview.records[1].issues, [
    "missing_recipient",
    "missing_subject",
    "missing_body",
  ]);
  assert.ok(preview.records[2].issues.includes("duplicate_recipient"));
  assert.ok(
    preview.records[2].issues.includes("recipient_suppressed_by_source"),
  );
  assert.ok(preview.records[4].issues.includes("opted_out"));
  assert.ok(preview.records[5].issues.includes("suppressed"));
  assert.equal(preview.records.at(-1)?.issues.length, 0);
});
test("preview does not infer full coverage, ignores blank rows and rejects changed overlapping data", () => {
  const input = {
    spreadsheetId: spreadsheet,
    sheetName: sheet,
    gridRowCount: 10,
    pages: [page([headers, lead()], 1, 4)],
  };
  const partial = prepareLeadPreview(input);
  assert.equal(partial.complete, false);
  assert.deepEqual(partial.missingRanges, [{ start: 5, end: 10 }]);
  assert.throws(
    () =>
      prepareLeadPreview({
        ...input,
        pages: [...input.pages, page([lead("changed@example.com")], 2, 2)],
      }),
    /changed/,
  );
  assert.throws(
    () => prepareLeadPreview({ ...input, pages: [page([lead()], 2, 2)] }),
    /header/,
  );
  assert.throws(
    () =>
      prepareLeadPreview({
        ...input,
        pages: [{ ...input.pages[0], majorDimension: "COLUMNS" }],
      }),
    /row-major/,
  );
});
test("verified read evidence binds toolkit, account, version and source ID; previews assemble across bounded pages", () => {
  const action = {
    toolkit: "googlesheets",
    tool: valueTool.slug,
    accountId: "a",
    version: "v1",
    write: false,
    args: { spreadsheet_id: spreadsheet },
  };
  const metadata = {
    position: 0,
    action: { ...action, tool: "GOOGLESHEETS_GET_SPREADSHEET_INFO" },
    output: {
      successful: true,
      data: {
        sheets: [
          { properties: { title: sheet, gridProperties: { rowCount: 5 } } },
        ],
      },
    },
  };
  const read = {
    position: 1,
    action,
    output: {
      successful: true,
      data: page([headers, lead()], 1, 4),
      logId: "log-real",
    },
  };
  const tail = {
    position: 2,
    action,
    output: { successful: true, data: page([lead("next@example.com")], 5, 5) },
  };
  assert.equal(verifiedSheetPages([read]).length, 1);
  assert.equal(
    verifiedSheetPages([
      { ...read, output: { ...read.output, truncated: true } },
    ]).length,
    0,
  );
  assert.equal(
    verifiedSheetPages([
      {
        ...read,
        output: {
          ...read.output,
          evidence: {
            integration: "googlesheets",
            accountId: "other",
            action: valueTool.slug,
            version: "v1",
            write: false,
            checkedAt: "now",
          },
        },
      },
    ]).length,
    0,
  );
  const preview = campaignFromObservations([metadata, read, tail]);
  assert.equal(preview?.complete, true);
  assert.equal(preview?.counts.valid, 2);
});
test("a Sheet-to-Gmail objective requires Sheet content, not an unrelated Gmail source message", () => {
  const definition = jobDefinition(
    jobInput.parse({
      objective:
        "Find personalized lead emails in my Google Sheet and prepare them for Gmail delivery",
      employeeId: "30000000-0000-4000-8000-000000000001",
      key: "40000000-0000-4000-8000-000000000001",
    }),
    [
      { toolkit: "googlesheets", accountId: "s", name: "Sheets" },
      { toolkit: "gmail", accountId: "g", name: "Gmail" },
    ],
  );
  assert.equal(needsEmailContents(definition), false);
  assert.match(
    completionEvidenceError(definition, [
      {
        action: { toolkit: "googledrive", write: false },
        output: { successful: true, data: { downloaded_file_content: "file" } },
      },
    ]) || "",
    /cell/,
  );
});
test("large nested result presentation cannot invalidate a successful provider receipt", () => {
  const data = {
    items: Array.from({ length: 25 }, (_, i) => ({ name: `item ${i}` })),
    total: 25,
  };
  const presentation = normalizeToolResult(data);
  assert.ok(presentation.items.length <= 25);
  assert.ok(presentation.notice);
});

test("fallback argument preparation preserves explicit spreadsheet and CSV-tab identifiers", () => {
  const objective = `Read spreadsheet ${spreadsheet}, worksheet ${sheet}`;
  assert.doesNotThrow(() =>
    assertSheetReadScope(objective, {
      spreadsheet_id: spreadsheet,
      range: `'${sheet}'!A1:J4`,
    }),
  );
  assert.throws(
    () =>
      assertSheetReadScope(objective, {
        spreadsheet_id: "other",
        range: `'${sheet}'!A1:J4`,
      }),
    /spreadsheet ID/,
  );
  assert.throws(
    () =>
      assertSheetReadScope(objective, {
        spreadsheet_id: spreadsheet,
        range: "Sheet1!A1:J4",
      }),
    /worksheet tab/,
  );
});

test("wide recovered values ranges project A:J and combine quoted and unquoted tab names", () => {
  const action = {
    toolkit: "googlesheets",
    tool: valueTool.slug,
    accountId: "a",
    version: "v1",
    write: false,
    args: { spreadsheet_id: spreadsheet },
  };
  const metadata = {
    action: { ...action, tool: "GOOGLESHEETS_GET_SPREADSHEET_INFO" },
    output: {
      successful: true,
      data: {
        sheets: [
          { properties: { title: sheet, gridProperties: { rowCount: 5 } } },
        ],
      },
    },
  };
  const wide = {
    action,
    output: {
      successful: true,
      data: {
        range: `${sheet}!A1:L4`,
        values: [headers, lead(), lead("two@example.com")],
      },
    },
  };
  const narrow = {
    action,
    output: {
      successful: true,
      data: { range: `'${sheet}'!A5:J5`, values: [lead("three@example.com")] },
    },
  };
  const preview = campaignFromObservations([metadata, wide, narrow]);
  assert.equal(preview?.complete, true);
  assert.equal(preview?.counts.valid, 3);
  assert.equal(preview?.records[0].body, body);
});

test("validation-rule readers are not cell-value capabilities", () => {
  assert.equal(
    isSheetValueReader({
      slug: "GOOGLESHEETS_GET_DATA_VALIDATION_RULES",
      toolkit: "googlesheets",
      description: "Get validation rules and allowed cell values",
    }),
    false,
  );
});
