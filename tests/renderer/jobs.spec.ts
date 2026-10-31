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
    await page
      .getByRole("button", { name: "Autopilot (YOLO)", exact: true })
      .click();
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
