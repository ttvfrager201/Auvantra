import { test, expect } from "@playwright/test";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
const employee = "30000000-0000-4000-8000-000000000001";
const bundle = buildSync({
  stdin: {
    contents: `import React from 'react';import{createRoot}from'react-dom/client';import{Jobs}from'./src/components/jobs';createRoot(document.getElementById('root')).render(<Jobs owner agents={[{id:'${employee}',name:'Alex',status:'active',toolLimit:10}]}/>);`,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  outdir: "/tmp/agentos-renderer-jobs",
  define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
}).outputFiles.find((f) => f.path.endsWith(".js"))!.text;
const css = readFileSync("src/components/jobs.css", "utf8");
for (const width of [360, 844, 1440])
  test(`autonomous Start and exact action review work at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    const jobs: Record<string, unknown>[] = [];
    let pending = true;
    const requests: Record<string, unknown>[] = [];
    await page.route("**/api/jobs", async (route) => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        requests.push(body);
        if (body.action === "start") {
          jobs.push({
            id: "job-1",
            employee_id: employee,
            objective: body.input.objective,
            mode: "review",
            status: "waiting_approval",
            state: {
              pendingHash: "hash",
              pending: {
                toolkit: "gmail",
                tool: "GMAIL_REPLY_TO_THREAD",
                accountId: "account",
                args: {
                  recipient_email: "infusion201@gmail.com",
                  message_body: "Keep studying!",
                },
                sources: [
                  {
                    resourceId: "m1",
                    data: {
                      sender: "infusion201@gmail.com",
                      subject: "Exam Grade",
                      messageText: "My exam grade is 65%",
                    },
                  },
                ],
              },
            },
            model_calls: 4,
            tool_calls: 2,
            external_actions: 0,
          });
          return route.fulfill({ json: { job: jobs[0] } });
        }
        if (body.action === "edit") {
          (jobs[0].state as { pending: { args: unknown } }).pending.args =
            body.arguments;
          return route.fulfill({ json: { job: jobs[0] } });
        }
        if (body.action === "approve") {
          jobs[0].status = "queued";
          pending = false;
          return route.fulfill({ json: { job: jobs[0] } });
        }
        if (body.action === "cancel") {
          jobs[0].status = "cancelled";
          return route.fulfill({ json: { job: jobs[0] } });
        }
        if (body.action === "delete") {
          jobs.splice(0);
          return route.fulfill({ json: { deleted: body.id } });
        }
        return route.fulfill({ json: {} });
      }
      return route.fulfill({
        json: {
          jobs,
          steps: [],
          events: jobs.length
            ? [
                {
                  id: 1,
                  job_id: "job-1",
                  kind: "review",
                  message: pending
                    ? "Waiting for your approval."
                    : "Action approved. The employee will resume.",
                  created_at: new Date().toISOString(),
                },
              ]
            : [],
        },
      });
    });
    await page.route("http://localhost:3345/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<style>*{box-sizing:border-box}body{background:#100d17;margin:0;padding:18px;font-family:Arial}${css}</style><div id="root"></div>`,
      }),
    );
    await page.goto("http://localhost:3345/");
    await page.addScriptTag({ content: bundle });
    await expect(
      page.getByRole("heading", { name: "Give your employee a job" }),
    ).toBeVisible();
    await page
      .getByLabel("What should get done?")
      .fill(
        "Check emails from infusion201@gmail.com and prepare encouraging replies for exam grades below 80%.",
      );
    await expect(
      page.getByRole("button", { name: "Review", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Review proposed change" }),
    ).toBeVisible();
    await expect(
      page.getByText("My exam grade is 65%", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Advanced budgets", { exact: true }),
    ).toHaveCount(0);
    expect(requests[0].action).toBe("start");
    expect((requests[0].input as { mode: string }).mode).toBe("review");
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("message body").fill("You can do it!");
    await page.getByRole("button", { name: "Save edits for review" }).click();
    await expect(
      page.getByText("You can do it!", { exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: `test-results/ai-jobs-${width}.png`,
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Review proposed change" }),
    ).toHaveCount(0);
    expect(requests.filter((r) => r.action === "start")).toHaveLength(1);
    expect(requests.some((r) => r.action === "approve")).toBe(true);
    await expect(
      page.getByText("Advanced · existing workflows and approvals", {
        exact: true,
      }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Delete job", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Alex’s activity" }),
    ).toHaveCount(0);
    expect(requests.some((r) => r.action === "delete")).toBe(true);
  });

for (const width of [360, 844, 1440])
  test(`Autopilot permissions are readable and event selection is automatic at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    const requests: Record<string, unknown>[] = [];
    await page.route("**/api/jobs", async (route) => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        requests.push(body);
        if (body.action === "scope")
          return route.fulfill({
            json: {
              capabilities: [
                {
                  accountId: "ca_private_account_identity",
                  toolkit: "gmail",
                  name: "gmail",
                  tools: [
                    {
                      slug: "GMAIL_REPLY_TO_THREAD",
                      name: "GMAIL_REPLY_TO_THREAD",
                      description: "Reply to an existing email thread.",
                    },
                    {
                      slug: "GMAIL_SEND_EMAIL",
                      name: "GMAIL_SEND_EMAIL",
                      description: "Send email.",
                    },
                  ],
                },
              ],
            },
          });
        if (body.action === "start")
          return route.fulfill({ json: { job: { id: "new-job" } } });
        return route.fulfill({ json: {} });
      }
      return route.fulfill({ json: { jobs: [], steps: [], events: [] } });
    });
    await page.route("http://localhost:3345/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<style>*{box-sizing:border-box}body{background:#100d17;margin:0;padding:18px;font-family:Arial}${css}</style><div id="root"></div>`,
      }),
    );
    await page.goto("http://localhost:3345/");
    await page.addScriptTag({ content: bundle });
    await page
      .getByLabel("What should get done?")
      .fill(
        "When infusion201@gmail.com emails an exam grade, reply with encouragement for grades below 80%.",
      );
    await page.getByRole("button", { name: "Autopilot", exact: true }).click();
    await expect(
      page.getByText("2 routine actions selected", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByLabel("Allowed destinations", { exact: false }),
    ).toHaveValue("infusion201@gmail.com");
    await expect(
      page.getByText("gmail · ca_private_account_identity", { exact: true }),
    ).not.toBeVisible();
    await page.getByRole("button", { name: "Send email", exact: true }).click();
    await expect(
      page.getByText("1 routine action selected", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("combobox", { name: "When", exact: true })
      .selectOption("event");
    await expect(
      page.getByText("Alex will choose how to listen", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Choose a supported event", { exact: true }),
    ).toHaveCount(0);
    await page.screenshot({
      path: `test-results/ai-jobs-autopilot-${width}.png`,
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page
      .getByRole("button", { name: "Authorize & Start", exact: true })
      .click();
    const start = requests.find((r) => r.action === "start")!;
    const input = start.input as {
      confirmation: boolean;
      timing: string;
      event?: unknown;
      scopes: { accountId: string; tools: string[]; recipients: string[] }[];
    };
    expect(input.confirmation).toBe(true);
    expect(input.timing).toBe("event");
    expect(input.event).toBeUndefined();
    expect(input.scopes).toEqual([
      {
        employeeId: employee,
        toolkit: "gmail",
        accountId: "ca_private_account_identity",
        tools: ["GMAIL_REPLY_TO_THREAD"],
        recipients: ["infusion201@gmail.com"],
      },
    ]);
    expect(requests.some((r) => r.action === "events")).toBe(false);
  });

test("campaign confirmation shows exact messages and cannot be mistaken for send approval", async ({
  page,
}) => {
  const rowAction = {
    toolkit: "googlesheets",
    tool: "GOOGLESHEETS_VALUES_GET",
    accountId: "s",
    version: "v1",
    write: false,
    args: { spreadsheet_id: "spreadsheet" },
  };
  const title = "outreach_leads_1355.csv";
  const snapshot = {
    jobs: [
      {
        id: "campaign",
        employee_id: employee,
        objective: "Prepare personalized outreach leads from my Google Sheet",
        mode: "review",
        status: "waiting_approval",
        state: {
          pendingHash: "bound-preview",
          pending: {
            tool: "AGENTOS_REVIEW_CAMPAIGN_PREVIEW",
            toolkit: "googlesheets",
            accountId: "s",
            args: { manifestHash: "private-hash" },
          },
        },
      },
    ],
    events: [],
    steps: [
      {
        job_id: "campaign",
        position: 0,
        status: "completed",
        action: { ...rowAction, tool: "GOOGLESHEETS_GET_SPREADSHEET_INFO" },
        output: {
          successful: true,
          data: {
            sheets: [
              { properties: { title, gridProperties: { rowCount: 4 } } },
            ],
          },
        },
      },
      {
        job_id: "campaign",
        position: 1,
        status: "completed",
        action: rowAction,
        output: {
          successful: true,
          data: {
            range: `${title}!A1:L4`,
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
                "Sample business",
                "lead@example.com",
                "",
                "",
                "",
                "Exact prepared subject",
                "Hi team,\n\nExact prepared body.",
              ],
            ],
          },
        },
      },
    ],
  };
  const posts: unknown[] = [];
  await page.route("**/api/jobs", (route) => {
    if (route.request().method() === "POST")
      posts.push(route.request().postDataJSON());
    return route.fulfill({ json: snapshot });
  });
  await page.route("http://jobs.test/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<div id="root"></div><style>${css}</style><script>${bundle}</script>`,
    }),
  );
  await page.goto("http://jobs.test/");
  await expect(
    page.getByRole("heading", { name: "Campaign review" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Confirm preview only" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Edit", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: /Sample business/ }).click();
  await expect(
    page
      .getByRole("region", { name: "Lead campaign preview" })
      .getByText("Exact prepared subject", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByText("Hi team,\n\nExact prepared body.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Confirm preview only" }).click();
  await expect
    .poll(() => posts)
    .toContainEqual({
      action: "approve",
      id: "campaign",
      expectedHash: "bound-preview",
    });
});

function campaignFixture(partial: boolean) {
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
  const values = [
    headers,
    ...Array.from({ length: 105 }, (_, i) => [
      `Northstar Services ${i + 1}`,
      i === 103 ? "invalid-address" : `lead${i + 1}@example.test`,
      "",
      "",
      i === 104 ? "Opted out" : "",
      `Prepared subject ${i + 1}`,
      i === 103
        ? ""
        : `Hi Northstar ${i + 1},\n\nThis is the exact prepared message.\n\nThank you.`,
      "Website",
      "",
      "",
    ]),
  ];
  const action = {
    toolkit: "googlesheets",
    tool: "GOOGLESHEETS_VALUES_GET",
    accountId: "source",
    version: "v1",
    write: false,
    args: { spreadsheet_id: "source-sheet" },
  };
  const steps: any[] = [
    {
      job_id: "review-job",
      position: 0,
      status: "completed",
      action: { ...action, tool: "GOOGLESHEETS_GET_SPREADSHEET_INFO" },
      output: {
        successful: true,
        data: {
          sheets: [
            {
              properties: {
                title: "outreach.csv",
                gridProperties: { rowCount: values.length },
              },
            },
          ],
        },
      },
    },
  ];
  const scanned = partial ? 26 : values.length;
  for (let start = 0; start < scanned; start += 100)
    steps.push({
      job_id: "review-job",
      position: steps.length,
      status: "completed",
      action,
      output: {
        successful: true,
        data: {
          range: `'outreach.csv'!A${start + 1}:J${Math.min(start + 100, scanned)}`,
          values: values.slice(start, Math.min(start + 100, scanned)),
        },
      },
    });
  return {
    jobs: [
      {
        id: "review-job",
        employee_id: employee,
        objective:
          "Read personalized outreach leads from my Google Sheet and prepare the campaign for review",
        mode: "review",
        status: partial ? "blocked" : "waiting_approval",
        tool_calls: 4,
        error: partial
          ? "This employee's configured limit is 4 tool calls per job; the next operation requires call 5."
          : null,
        state: partial
          ? {}
          : {
              pendingHash: "preview-v1",
              pending: {
                tool: "AGENTOS_REVIEW_CAMPAIGN_PREVIEW",
                toolkit: "googlesheets",
                accountId: "source",
                args: {},
              },
            },
      },
    ],
    steps,
    agents: [
      {
        id: employee,
        name: "Alex",
        status: "active",
        toolLimit: partial ? 4 : 10,
      },
    ],
    events: Array.from({ length: 30 }, (_, i) => ({
      id: i,
      job_id: "review-job",
      kind: "activity",
      message: `Historical operation ${i + 1}`,
      created_at: "2026-11-03T10:00:00Z",
    })),
  };
}
async function mountCampaign(
  page: import("@playwright/test").Page,
  partial = false,
  confirmed = false,
) {
  const snapshot = campaignFixture(partial);
  if (confirmed) {
    snapshot.jobs[0].status = "blocked";
    snapshot.jobs[0].error =
      "Campaign preview confirmed. Delivery remains pending: verify the external suppression list, sender identity and Gmail capacity before enabling batch sending.";
    (snapshot.jobs[0].state as any).approvedHash = "preview-v1";
  }
  const writes: { url: string; body: any }[] = [];
  await page.route("**/api/agents/*", (route) => {
    writes.push({
      url: route.request().url(),
      body: route.request().postDataJSON(),
    });
    snapshot.agents[0].toolLimit = 10;
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/jobs", (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      writes.push({ url: route.request().url(), body });
      if (body.action === "retry") {
        snapshot.jobs[0].status = "queued";
        snapshot.jobs[0].error = null;
      }
      return route.fulfill({ json: { job: snapshot.jobs[0] } });
    }
    return route.fulfill({ json: snapshot });
  });
  await page.route("http://campaign.test/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<style>*{box-sizing:border-box}body{background:#100d17;margin:0;padding:18px;font-family:Arial}${css}</style><div id="root"></div>`,
    }),
  );
  await page.goto("http://campaign.test/");
  await page.addScriptTag({ content: bundle });
  await expect(
    page.getByRole("heading", { name: "Campaign review" }),
  ).toBeVisible();
  return writes;
}

test("campaign recipients are paginated, searchable and filtered without provider calls", async ({
  page,
}) => {
  const writes = await mountCampaign(page);
  const recipients = page.getByRole("group", {
    name: "Recipients",
    exact: true,
  });
  await expect(recipients.getByRole("button")).toHaveCount(20);
  await expect(page.getByLabel("Prepared email body")).toHaveText(
    "Hi Northstar 1,\n\nThis is the exact prepared message.\n\nThank you.",
  );
  await page.getByRole("button", { name: "Next recipient page" }).click();
  await expect(page.getByLabel("Prepared email body")).toContainText(
    "Hi Northstar 21,",
  );
  await page
    .getByRole("searchbox", { name: "Search recipients" })
    .fill("LEAD100@EXAMPLE.TEST");
  await expect(recipients.getByRole("button")).toHaveCount(1);
  await expect(page.getByLabel("Prepared email body")).toContainText(
    "Hi Northstar 100,",
  );
  await page
    .getByRole("searchbox", { name: "Search recipients" })
    .fill("does-not-exist");
  await expect(page.getByText("No matching recipients")).toBeVisible();
  await expect(page.getByText("No message selected")).toBeVisible();
  await page.getByRole("searchbox", { name: "Search recipients" }).fill("");
  await page.getByRole("button", { name: "Excluded", exact: true }).click();
  await expect(recipients.getByRole("button")).toHaveCount(2);
  await expect(page.getByText("Invalid email", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Prepared email body")).toHaveText(
    "No email body provided",
  );
  await expect(
    page.getByText("Historical operation 1", { exact: true }),
  ).not.toBeVisible();
  expect(writes).toEqual([]);
});

for (const width of [360, 844, 1440])
  test(`partial campaign review has a clear consent gate and fits ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1100 });
    const writes = await mountCampaign(page, true);
    await expect(
      page.getByRole("region", { name: "Start an AI job" }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Partial preview · more rows remain"),
    ).toBeVisible();
    await expect(
      page.getByRole("progressbar", { name: "Worksheet rows scanned" }),
    ).toHaveAttribute("value", "26");
    const continueButton = page.getByRole("button", {
      name: "Save limit & continue reading",
    });
    await expect(continueButton).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Retry", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Confirm preview only" }),
    ).toHaveCount(0);
    expect(writes).toEqual([]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    if (width === 360 || width === 1440)
      await page.screenshot({
        path: `.data/campaign-review-${width}.png`,
        fullPage: true,
      });
    await page
      .getByRole("checkbox", {
        name: "I allow Alex up to 10 tool calls per task.",
      })
      .check();
    await expect(continueButton).toBeEnabled();
    await continueButton.click();
    await expect.poll(() => writes.length).toBe(2);
    expect(writes[0].url).toContain(`/api/agents/${employee}`);
    expect(writes[0].body).toEqual({ toolLimit: 10 });
    expect(writes[1].body).toEqual({ action: "retry", id: "review-job" });
  });

test("failed limit updates never queue the campaign or submit approval", async ({
  page,
}) => {
  const writes = await mountCampaign(page, true);
  await page.route("**/api/agents/*", (route) =>
    route.fulfill({
      status: 403,
      json: { error: "Your session no longer permits employee changes." },
    }),
  );
  await page
    .getByRole("checkbox", {
      name: "I allow Alex up to 10 tool calls per task.",
    })
    .check();
  await page
    .getByRole("button", { name: "Save limit & continue reading" })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Your session no longer permits employee changes.",
  );
  expect(writes).toEqual([]);
  await expect(
    page.getByText("Partial preview · more rows remain"),
  ).toBeVisible();
});

test("verified preview confirmation becomes a delivery-pending state rather than a retry error", async ({
  page,
}) => {
  const writes = await mountCampaign(page, false, true);
  await expect(page.locator(".campaign-state")).toContainText(
    "Preview confirmed",
  );
  await expect(
    page.getByText("Delivery checks pending", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Confirm preview only" }),
  ).toHaveCount(0);
  await expect(page.locator(".jobs-error")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("natural timing requires confirmation and preserves minutes in the Start request", async ({
  page,
}) => {
  const starts: any[] = [];
  await page.route("**/api/jobs", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      if (body.action === "start") starts.push(body.input);
      return route.fulfill({ json: { job: { id: "scheduled-job" } } });
    }
    return route.fulfill({ json: { jobs: [], steps: [], events: [] } });
  });
  await page.route("http://localhost:3345/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<style>${css}</style><div id="root"></div>`,
    }),
  );
  await page.goto("http://localhost:3345/");
  await page.addScriptTag({ content: bundle });
  await page
    .getByLabel("What should get done?")
    .fill("Every morning at 9:30 check customer inquiries.");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Confirm");
  expect(starts).toHaveLength(0);
  await page
    .getByRole("button", { name: "Confirm timing", exact: true })
    .click();
  await expect(
    page.getByRole("combobox", { name: "When", exact: true }),
  ).toHaveValue("daily");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect.poll(() => starts.length).toBe(1);
  expect(starts[0].hour).toBe(9);
  expect(starts[0].minute).toBe(30);
  expect(starts[0].timing).toBe("daily");
});
