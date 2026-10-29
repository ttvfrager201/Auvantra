import { definitionSchema } from "../../src/lib/workflows/schema";
import { test, expect } from "@playwright/test";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
const employee = "a1111111-1111-4111-8111-111111111111";
const script = buildSync({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {Workflows} from './src/components/workflows';createRoot(document.getElementById('root')).render(<Workflows owner agents={[{id:'${employee}',name:'Alex',status:'active',toolLimit:10}]}/>);`,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
}).outputFiles[0].text;
const css = readFileSync("src/components/workflows.css", "utf8");
for (const width of [360, 844, 1440]) {
  test(`workflow review, creation and controls fit ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const definition = {
      name: "Morning records",
      purpose: "Retrieve GitHub and Drive records",
      employeeId: employee,
      trigger: "manual",
      retries: 2,
      steps: [
        {
          name: "Read repositories",
          employeeId: employee,
          toolkit: "github",
          instruction: "List repositories",
          arguments: {},
          approval: false,
        },
      ],
    };
    const workflow = {
      id: "w1",
      name: definition.name,
      status: "draft",
      version: 1,
      next_at: null,
      employee_id: employee,
      user_id: "u",
      definition: JSON.stringify(definition),
    };
    const requests: Record<string, unknown>[] = [];
    await page.route("**/api/workflows", async (route) => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        requests.push(body);
        if (body.action === "activate") workflow.status = "active";
        return route.fulfill({ json: { ok: true, id: "w1" } });
      }
      return route.fulfill({
        json: {
          workflows: [workflow],
          runs: [],
          steps: [],
          approvals: [],
          notifications: [],
        },
      });
    });
    await page.route("**/api/integrations?statusOnly=1", (route) =>
      route.fulfill({
        json: {
          connected: ["github", "googledrive"],
          accounts: [{ id: "github-account", slug: "github" }],
        },
      }),
    );
    await page.route("http://localhost:3344/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<style>*{box-sizing:border-box}body{margin:0;background:#100d17;font-family:Arial}${css}</style><div id="root"></div>`,
      }),
    );
    await page.goto("http://localhost:3344/");
    await page.addScriptTag({ content: script });
    await expect(
      page.getByRole("heading", { name: "Workflows", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: /Morning records/ }).click();
    await expect(page.locator(".wf-timeline-card").first()).toContainText(
      "Trigger",
    );
    await page
      .locator(".wf-overview")
      .screenshot({ path: `test-results/workflow-dashboard-${width}.png` });
    await page.getByRole("button", { name: "Review & activate" }).click();
    await expect(
      page.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    expect(requests.some((r) => r.action === "activate")).toBe(true);
    await page.getByRole("button", { name: "Create workflow" }).click();
    await expect(
      page.getByRole("heading", { name: "Create with Alex" }),
    ).toBeVisible();
    await page.getByText("Build manually", { exact: true }).click();
    await page.getByRole("button", { name: "Add step", exact: true }).click();
    await expect(page.getByLabel("Step name", { exact: true })).toBeVisible();
    await page.getByLabel("Step name", { exact: true }).fill("Read GitHub");
    await expect(
      page.getByRole("combobox", { name: "Approval mode", exact: true }),
    ).toHaveValue("manual");
    await page
      .getByRole("combobox", { name: "Approval mode", exact: true })
      .selectOption("automatic");
    await page
      .getByLabel(
        "Allowed email recipients or project destinations (comma separated)",
      )
      .fill("project");
    const confirmation = page.getByRole("checkbox", {
      name: "I authorize these routine actions for this workflow and these destinations.",
    });
    await confirmation.check();
    await expect(confirmation).toBeChecked();
    await page
      .getByLabel("Name", { exact: true })
      .fill("Changed objective scope");
    await expect(confirmation).not.toBeChecked();
    await page
      .getByRole("combobox", { name: "Approval mode", exact: true })
      .selectOption("manual");
    await expect(
      page.getByRole("button", { name: "Save draft for review" }),
    ).toBeEnabled();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: `test-results/workflows-${width}.png`,
      fullPage: true,
    });
  });
}

for (const width of [360, 844, 1440]) {
  test(`reference dashboard filters and exact approval review work at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const definition = (name: string, apps: string[]) => ({
      name,
      purpose:
        name === "Morning inbox assistant"
          ? "Summarize important emails and organize tasks"
          : name === "Weekly payroll review"
            ? "Collect employee hours and prepare a report"
            : "Track video performance and prepare insights",
      employeeId: employee,
      trigger: "manual",
      retries: 2,
      steps: apps.map((toolkit, i) => ({
        name: i === 0 ? "Collect records" : "Prepare report",
        employeeId: employee,
        toolkit,
        instruction:
          i === 0
            ? "Retrieve the requested records"
            : "Prepare a report from verified records",
        arguments: {},
        approval: i === 1,
      })),
    });
    const workflows = [
      {
        id: "inbox",
        status: "active",
        definition: definition("Morning inbox assistant", ["gmail", "monday"]),
      },
      {
        id: "payroll",
        status: "active",
        definition: definition("Weekly payroll review", ["clockify", "gusto"]),
      },
      {
        id: "youtube",
        status: "paused",
        definition: definition("YouTube analytics report", [
          "youtube",
          "googlesheets",
        ]),
      },
    ].map((w) => ({
      ...w,
      name: w.definition.name,
      employee_id: employee,
      user_id: "owner",
      version: 1,
      next_at: null,
      definition: JSON.stringify(w.definition),
    }));
    const runs = [
      {
        id: "payroll-run",
        workflow_id: "payroll",
        version: 1,
        status: "waiting_approval",
        cursor: 1,
        created_at: Date.now(),
        finished_at: null,
        error: null,
      },
      {
        id: "inbox-run",
        workflow_id: "inbox",
        version: 1,
        status: "completed",
        cursor: 2,
        created_at: Date.now() - 60000,
        finished_at: Date.now() - 30000,
        error: null,
      },
    ];
    const action = {
      tool: "GUSTO_SUBMIT_PAYROLL",
      toolkit: "gusto",
      accountId: "fixture-account",
      version: "20261027",
      args: { payroll_id: "fixture-payroll" },
    };
    const approvals = [
      {
        id: "approval-fixture",
        run_id: "payroll-run",
        position: 1,
        status: "pending",
        action: JSON.stringify(action),
        expires_at: Date.now() + 3600000,
      },
    ];
    const steps = [
      {
        run_id: "payroll-run",
        position: 0,
        employee_id: employee,
        status: "completed",
        action: JSON.stringify({
          tool: "CLOCKIFY_GET_TIME_ENTRIES",
          toolkit: "clockify",
        }),
        output: JSON.stringify({
          successful: true,
          presentation: {
            version: 1,
            items: [
              { kind: "record", title: "Verified time entries", fields: [] },
            ],
          },
        }),
      },
      {
        run_id: "payroll-run",
        position: 1,
        employee_id: employee,
        status: "prepared",
        action: JSON.stringify(action),
        output: null,
      },
    ];
    const commands: Record<string, unknown>[] = [];
    await page.route("**/api/workflows", (route) => {
      if (route.request().method() === "POST") {
        const command = route.request().postDataJSON();
        commands.push(command);
        if (command.action === "decide") {
          approvals[0].status = command.approve ? "consumed" : "rejected";
          runs[0].status = command.approve ? "queued" : "cancelled";
        }
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({
        json: { workflows, runs, steps, approvals, notifications: [] },
      });
    });
    await page.route("**/api/integrations?statusOnly=1", (route) =>
      route.fulfill({
        json: {
          connected: ["gmail", "monday", "clockify", "gusto"],
          accounts: [],
        },
      }),
    );
    await page.route("http://localhost:3344/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<style>*{box-sizing:border-box}body{margin:0;background:#09090c;font-family:Arial}${css}</style><div id="root"></div>`,
      }),
    );
    await page.goto("http://localhost:3344/");
    await page.addScriptTag({ content: script });
    await expect(
      page.getByRole("button", { name: /Morning inbox assistant/ }),
    ).toBeVisible();
    await expect(page.locator(".wf-stats > div").nth(0)).toHaveText(
      /2Active workflows/,
    );
    await expect(page.locator(".wf-stats > div").nth(1)).toHaveText(
      /1Completed runs/,
    );
    await page.locator(".wf-overview").screenshot({
      path: `test-results/workflow-reference-dashboard-${width}.png`,
    });
    await page.getByRole("button", { name: "Paused", exact: true }).click();
    await expect(
      page.getByRole("button", { name: /YouTube analytics report/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Morning inbox assistant/ }),
    ).toHaveCount(0);
    await page
      .getByRole("button", { name: "Needs approval", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: /YouTube analytics report/ }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: /Weekly payroll review/ }).click();
    await expect(
      page.getByRole("heading", { name: "Workflow Activity", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Approval required", { exact: true }),
    ).toBeVisible();
    await page.locator(".wf-definition").screenshot({
      path: `test-results/workflow-reference-timeline-${width}.png`,
    });
    await page.locator(".wf-activity").screenshot({
      path: `test-results/workflow-reference-activity-${width}.png`,
    });
    await page
      .getByRole("button", { name: "Review action", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Approve exact action" }),
    ).toBeVisible();
    await expect(page.locator(".wf-approval-details pre")).toContainText(
      "fixture-payroll",
    );
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Approve exact action" }),
    ).toHaveCount(0);
    expect(commands).toContainEqual({
      action: "decide",
      id: "approval-fixture",
      approve: false,
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  });
}

test("Create with Alex generates a proposal and saves it before activation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 900 });
  const proposal = {
    name: "Morning Inbox Assistant",
    purpose: "Summarize important emails and organize tasks",
    employeeId: employee,
    trigger: "scheduled",
    schedule: {
      kind: "daily",
      hour: 8,
      minute: 0,
      weekday: 5,
      day: 1,
      minutes: 60,
    },
    retries: 2,
    steps: [
      {
        name: "Read Gmail",
        employeeId: employee,
        toolkit: "gmail",
        instruction: "Find important unread customer emails",
        arguments: {},
        approval: false,
      },
      {
        name: "Create Monday.com tasks",
        employeeId: employee,
        toolkit: "monday",
        instruction: "Add tasks for important customer requests",
        arguments: {},
        approval: true,
      },
    ],
  };
  const commands: Record<string, unknown>[] = [];
  const workflows: Record<string, unknown>[] = [];
  await page.route("**/api/workflows", (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      commands.push(body);
      if (body.action === "propose") return route.fulfill({ json: proposal });
      if (body.action === "save")
        workflows.push({
          id: "saved-workflow",
          name: body.definition.name,
          status: "draft",
          version: 1,
          next_at: null,
          employee_id: employee,
          user_id: "owner",
          definition: JSON.stringify(body.definition),
        });
      if (body.action === "activate") workflows[0].status = "active";
      return route.fulfill({ json: { id: "saved-workflow", ok: true } });
    }
    return route.fulfill({
      json: {
        workflows,
        runs: [],
        steps: [],
        approvals: [],
        notifications: [],
      },
    });
  });
  await page.route("**/api/integrations?statusOnly=1", (route) =>
    route.fulfill({ json: { connected: ["gmail", "monday"], accounts: [] } }),
  );
  await page.route("http://localhost:3344/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<style>*{box-sizing:border-box}body{margin:0;background:#09090c;font-family:Arial}${css}</style><div id="root"></div>`,
    }),
  );
  await page.goto("http://localhost:3344/");
  await page.addScriptTag({ content: script });
  await page.getByRole("button", { name: "Create workflow" }).click();
  await page
    .getByLabel("Describe a process", { exact: true })
    .fill(
      "Every morning at 8 AM, check important customer emails and create Monday.com tasks.",
    );
  await page
    .locator(".wf-editor")
    .screenshot({ path: "test-results/workflow-reference-create.png" });
  await page
    .getByRole("button", { name: "Generate workflow", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Morning Inbox Assistant", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".wf-proposal")).toContainText(
    "Every day at 8:00 AM UTC",
  );
  await expect(page.locator(".wf-timeline-card")).toHaveCount(4);
  await expect(
    page.getByText("Approval checkpoint", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Activate", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  expect(commands.map((c) => c.action)).toEqual([
    "propose",
    "save",
    "activate",
  ]);
  expect(commands[1].definition).toEqual(definitionSchema.parse(proposal));
});
