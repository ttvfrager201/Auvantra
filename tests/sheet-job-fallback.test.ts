import { test } from "node:test";
import assert from "node:assert/strict";
import { tickJob } from "../src/lib/jobs/engine";
import { jobDefinition } from "../src/lib/jobs/definition";
import {
  jobInput,
  type Job,
  type JobRepository,
  type JobStep,
} from "../src/lib/jobs/schema";
import type { WorkflowServices, Decision } from "../src/lib/workflows/engine";
import { hash } from "../src/lib/workflows/store";
import type { Action } from "../src/lib/workflows/schema";
const spreadsheetId = "1_cPw-3sozC1NiTJFXXW2H7hUI4vBEmLdKbY--rPxmk4";
const objective = `Find personalized lead emails in my Google Sheet ${spreadsheetId}, worksheet outreach_leads_1355.csv, and prepare them for delivery.`;
const input = jobInput.parse({
  objective,
  employeeId: "30000000-0000-4000-8000-000000000001",
  key: "40000000-0000-4000-8000-000000000001",
});
const definition = jobDefinition(input, [
  { toolkit: "googlesheets", accountId: "s", name: "Sheets" },
  { toolkit: "gmail", accountId: "g", name: "Gmail" },
  { toolkit: "googledrive", accountId: "d", name: "Drive" },
]);
const reader = {
  slug: "GOOGLESHEETS_VALUES_GET",
  toolkit: "googlesheets",
  name: "Get spreadsheet values",
  description: "Read cell values from a spreadsheet range",
};
function fixture(
  decision: Decision,
  history: JobStep[] = [],
  readerAvailable = true,
) {
  let job = {
    id: "job",
    organization_id: "org",
    user_id: "user",
    employee_id: input.employeeId,
    objective,
    definition,
    state: {},
    status: "running",
    cursor: history.length,
    tool_calls: 0,
    runtime_ms: 0,
    attempts: 0,
    lease_token: "lease",
  } as Job;
  const operations: { operation: string; payload: Record<string, unknown> }[] =
    [];
  const prepared: unknown[] = [];
  let executions = 0;
  const store: JobRepository = {
    claim: async () => job,
    history: async () => history,
    mutate: async (_job, operation, payload = {}) => {
      operations.push({ operation, payload });
      if (operation === "plan")
        job = {
          ...job,
          state: { ...job.state, planned: payload.step as never },
        };
      if (operation === "prepare")
        job = {
          ...job,
          state: { ...job.state, pending: payload.action as never },
        };
      return job;
    },
  };
  const services: WorkflowServices = {
    identity: async () => ({
      id: "user",
      orgId: "org",
      name: "Owner",
      email: "owner@example.com",
      role: "owner",
    }),
    employee: async () => {},
    discover: async () => (readerAvailable ? [reader] : []),
    decide: async () => decision,
    prepare: async (_user, step) => {
      prepared.push(step);
      return {
        tool: step.tool!,
        toolkit: step.toolkit,
        accountId: step.toolkit === "gmail" ? "g" : "s",
        version: "v1",
        write: step.toolkit === "gmail",
        approval: false,
        args: {
          spreadsheet_id: spreadsheetId,
          range: "'outreach_leads_1355.csv'!A1:J4",
        },
      };
    },
    authorize: async () => {},
    execute: async () => {
      executions++;
      return {
        successful: true,
        data: {
          range: "outreach_leads_1355.csv!A1:J4",
          values: [["Business", "Public Email"]],
        },
      };
    },
  };
  return {
    store,
    services,
    operations,
    prepared,
    get executions() {
      return executions;
    },
    setPending(action: Action) {
      job = {
        ...job,
        state: {
          pending: action,
          approvedHash: hash(action),
          planned: {
            name: "Send",
            employeeId: input.employeeId,
            toolkit: "gmail",
            tool: action.tool,
            instruction: objective,
            arguments: {},
            approval: true,
          },
        },
      };
    },
  };
}
test("false inability to parse a Drive download falls back to a permitted Sheets values reader", async () => {
  const history: JobStep[] = [
    {
      position: 0,
      status: "completed",
      action: {
        toolkit: "googledrive",
        tool: "GOOGLEDRIVE_DOWNLOAD_FILE",
        accountId: "d",
        write: false,
      },
      output: {
        successful: true,
        data: { downloaded_file_content: "external file reference" },
      },
    },
  ];
  const f = fixture(
    { kind: "blocked", summary: "Cannot parse CSV. Paste contacts." },
    history,
  );
  await tickJob(f.store, f.services);
  assert.equal(f.executions, 1);
  const step = f.prepared[0] as { tool: string; instruction: string };
  assert.equal(step.tool, reader.slug);
  assert.ok(step.instruction.includes(spreadsheetId));
  assert.match(step.instruction, /outreach_leads_1355.csv/);
  assert.equal(
    f.operations.some((o) => o.operation === "finish"),
    false,
  );
});
test("successful file download cannot satisfy a spreadsheet-content objective", async () => {
  const f = fixture(
    { kind: "complete", summary: "Downloaded the spreadsheet" },
    [
      {
        position: 0,
        status: "completed",
        action: {
          toolkit: "googledrive",
          tool: "GOOGLEDRIVE_DOWNLOAD_FILE",
          write: false,
        },
        output: { successful: true, data: { fileId: spreadsheetId } },
      },
    ],
    false,
  );
  await tickJob(f.store, f.services);
  assert.equal(f.executions, 0);
  assert.equal(f.operations.at(-1)?.payload.status, "blocked");
  assert.match(String(f.operations.at(-1)?.payload.error), /cell-values/);
});
test("even an approved individual Gmail action cannot bypass batch campaign safety", async () => {
  const f = fixture({ kind: "blocked", summary: "unused" });
  f.setPending({
    tool: "GMAIL_SEND_EMAIL",
    toolkit: "gmail",
    accountId: "g",
    version: "v1",
    write: true,
    approval: true,
    args: {
      recipient_email: "lead@example.com",
      subject: "Subject",
      body: "Body",
    },
  });
  await tickJob(f.store, f.services);
  assert.equal(f.executions, 0);
  assert.equal(f.operations.at(-1)?.payload.status, "blocked");
  assert.match(String(f.operations.at(-1)?.payload.error), /batch approval/);
  assert.equal(
    f.operations.some((o) => o.operation === "dispatch"),
    false,
  );
});

test("a partial lead sample plans the next unread bounded range rather than repeating the sample", async () => {
  const action = {
    tool: reader.slug,
    toolkit: "googlesheets",
    accountId: "s",
    version: "v1",
    write: false,
    args: { spreadsheet_id: spreadsheetId },
  };
  const history: JobStep[] = [
    {
      position: 0,
      status: "completed",
      action: { ...action, tool: "GOOGLESHEETS_GET_SPREADSHEET_INFO" },
      output: {
        successful: true,
        data: {
          sheets: [
            {
              properties: {
                title: "outreach_leads_1355.csv",
                gridProperties: { rowCount: 10 },
              },
            },
          ],
        },
      },
    },
    {
      position: 1,
      status: "completed",
      action,
      output: {
        successful: true,
        data: {
          range: "outreach_leads_1355.csv!A1:J4",
          values: [
            [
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
            ],
            ["Business", "lead@example.com", "", "", "", "Subject", "Body"],
          ],
        },
      },
    },
  ];
  const f = fixture(
    { kind: "blocked", summary: "Cannot parse the downloaded file" },
    history,
  );
  await tickJob(f.store, f.services);
  assert.equal(f.executions, 1);
  assert.match(
    (f.prepared[0] as { instruction: string }).instruction,
    /A5:J10/,
  );
});

test("a complete campaign enters an exact preview review checkpoint without Gmail or model processing", async () => {
  const action = {
    tool: reader.slug,
    toolkit: "googlesheets",
    accountId: "s",
    version: "v1",
    write: false,
    args: { spreadsheet_id: spreadsheetId },
  };
  const history: JobStep[] = [
    {
      position: 0,
      status: "completed",
      action: { ...action, tool: "GOOGLESHEETS_GET_SPREADSHEET_INFO" },
      output: {
        successful: true,
        data: {
          sheets: [
            {
              properties: {
                title: "outreach_leads_1355.csv",
                gridProperties: { rowCount: 4 },
              },
            },
          ],
        },
      },
    },
    {
      position: 1,
      status: "completed",
      action,
      output: {
        successful: true,
        data: {
          range: "outreach_leads_1355.csv!A1:L4",
          values: [
            [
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
            ],
            [
              "Business",
              "lead@example.com",
              "",
              "",
              "",
              "Subject",
              "Body\n\nLine two",
            ],
          ],
        },
      },
    },
  ];
  const f = fixture({ kind: "blocked", summary: "unused" }, history);
  f.services.decide = async () => {
    throw new Error("Model must not invent processing for ready source rows");
  };
  await tickJob(f.store, f.services);
  assert.equal(f.executions, 0);
  const prepared = f.operations.find((o) => o.operation === "prepare")?.payload
    .action as Action;
  assert.equal(prepared.tool, "AGENTOS_REVIEW_CAMPAIGN_PREVIEW");
  assert.equal(prepared.args.recipients, 1);
  assert.match(String(prepared.args.manifestHash), /^[a-f0-9]{64}$/);
  assert.equal(f.operations.at(-1)?.operation, "review");
  assert.equal(
    f.operations.some((o) => o.operation === "dispatch"),
    false,
  );
});
