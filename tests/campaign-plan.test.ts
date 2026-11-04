import { test } from "node:test";
import assert from "node:assert/strict";
import {
  campaignReadStep,
  campaignReviewAction,
} from "../src/lib/jobs/campaign-plan";
import { campaignFromObservations } from "../src/lib/sheet-evidence";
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
const action = {
  tool: "GOOGLESHEETS_VALUES_GET",
  toolkit: "googlesheets",
  accountId: "source",
  version: "v1",
  write: false,
  args: { spreadsheet_id: "spreadsheet" },
};
function observations(rows = 1358) {
  return [
    {
      action: { ...action, tool: "GOOGLESHEETS_GET_SPREADSHEET_INFO" },
      output: {
        successful: true,
        data: {
          sheets: [
            {
              properties: {
                title: "outreach.csv",
                gridProperties: { rowCount: rows },
              },
            },
          ],
        },
      },
    },
    {
      action,
      output: {
        successful: true,
        data: {
          range: "outreach.csv!A1:L100",
          values: [
            headers,
            [
              "Business",
              "lead@example.com",
              "",
              "",
              "",
              "Exact subject",
              "Exact\n\nbody",
            ],
          ],
        },
      },
    },
  ];
}
test("remaining source ranges use native batch reads with at most three bounded 100-row ranges", () => {
  const step = campaignReadStep(
    "Read personalized leads from Google Sheets",
    "employee",
    observations(),
    [
      {
        slug: action.tool,
        toolkit: "googlesheets",
        description: "Read cell values",
      },
      {
        slug: "GOOGLESHEETS_BATCH_GET",
        toolkit: "googlesheets",
        description: "Retrieves values from specified cell ranges",
      },
    ],
  );
  assert.equal(step?.tool, "GOOGLESHEETS_BATCH_GET");
  assert.match(step?.instruction || "", /A101:J200/);
  assert.match(step?.instruction || "", /A201:J300/);
  assert.match(step?.instruction || "", /A301:J400/);
  assert.doesNotMatch(step?.instruction || "", /A401:J500/);
});
test("spreadsheet metadata prerequisites cannot be replaced by table-schema reads", () => {
  const history = observations().slice(1);
  const step = campaignReadStep(
    "Read personalized leads from Google Sheets",
    "employee",
    history,
    [
      {
        slug: "GOOGLESHEETS_GET_TABLE_SCHEMA",
        toolkit: "googlesheets",
        description: "Metadata for a table in a spreadsheet",
      },
      {
        slug: "GOOGLESHEETS_GET_SPREADSHEET_INFO",
        toolkit: "googlesheets",
        description: "Retrieves spreadsheet metadata",
      },
    ],
  );
  assert.equal(step?.tool, "GOOGLESHEETS_GET_SPREADSHEET_INFO");
});
test("exact campaign preview confirmation binds message text and account without authorizing delivery", () => {
  const preview = campaignFromObservations(observations(100));
  assert.ok(preview?.complete);
  const original = campaignReviewAction(preview, "source");
  const changed = structuredClone(preview);
  changed.records[0].body = "Different body";
  assert.notEqual(
    campaignReviewAction(changed, "source").args.manifestHash,
    original.args.manifestHash,
  );
  assert.equal(original.write, false);
  assert.equal(original.approval, true);
  assert.match(
    String(original.args.purpose),
    /does not send emails or authorize delivery/,
  );
  assert.equal(original.accountId, "source");
});
