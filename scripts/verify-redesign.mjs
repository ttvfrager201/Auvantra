// Isolated browser QA: real components, synthetic test fixtures, no service credentials.
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
const out = "artifacts/ui-redesign";
mkdirSync(out, { recursive: true });
const cssFiles = [
  "src/app/globals.css",
  "src/app/premium.css",
  "src/app/workspace-design.css",
  "src/app/studio.css",
  "src/app/dashboard/agentos.css",
  "src/app/auvantra.css",
  "src/app/dashboard/dashboard.css",
  "src/app/dashboard/chat.css",
  "src/app/dashboard/ai-usage.css",
  "src/app/dashboard/chat-apps.css",
  "src/app/dashboard/integrations.css",
  "src/components/workflows.css",
  "src/app/dashboard/final-dashboard.css",
  "src/app/dashboard/workspace-tabs.css",
  "src/app/dashboard/task-desk.css",
  "src/app/aurora.css",
];
const agent = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Alex",
  role: "Supervisor",
  instructions: "Coordinate the team and help with approved tasks.",
  status: "active",
  toolLimit: 10,
};
const initial = {
  agents: [agent],
  business: {
    name: "QA workspace",
    services: "Research and operations",
    hours: "Weekdays",
    pricing: "Contact us",
    duration: 30,
    timezone: "UTC",
  },
  viewer: {
    id: "qa",
    orgId: "qa",
    name: "Reviewer",
    email: "qa@example.invalid",
    role: "owner",
  },
  geminiEnabled: false,
};
const fixture = {
  jobs: [],
  events: [],
  steps: [],
  worker: { available: true },
  workflows: [],
  runs: [],
  approvals: [],
  notifications: [],
  apps: [],
  accounts: [],
  connected: [],
  permissions: [],
  agents: [agent],
  total: 0,
  conversations: [],
  messages: [],
  usage: [],
  plans: [],
  invoices: [],
  active: true,
  enforced: false,
  configured: false,
  currentPlan: "free",
  currentLimits: null,
  limits: null,
};
await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {Dashboard} from './src/components/dashboard';import {AuthForm} from './src/components/auth-form';import './src/app/aurora.css';const section=location.pathname.split('/')[2]||'overview';const initial=${JSON.stringify(initial)};if(location.search.includes('empty'))initial.agents=[];createRoot(document.getElementById('root')).render(section==='login'?<AuthForm/>:<Dashboard initial={initial} section={section==='profile'?'agents':section} employeeId={section==='profile'?initial.agents[0]?.id:undefined}/>);`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  platform: "browser",
  format: "esm",
  jsx: "automatic",
  outfile: out + "/app.js",
  loader: { ".woff2": "file" },
  plugins: [
    {
      name: "browser-adapters",
      setup(b) {
        b.onResolve({ filter: /^next\/(link|image)$/ }, (a) => ({
          path: a.path,
          namespace: "shim",
        }));
        b.onLoad({ filter: /.*/, namespace: "shim" }, (a) => ({
          contents: a.path.endsWith("link")
            ? `import React from 'react';export default function Link({children,...p}){return <a {...p}>{children}</a>}`
            : `import React from 'react';export default function Image({fill,preload,priority,...p}){return <img {...p}/>} `,
          loader: "jsx",
          resolveDir: process.cwd(),
        }));
      },
    },
  ],
});
let css = cssFiles
  .map((f) => readFileSync(f, "utf8"))
  .join("\n")
  .replace(/@import[^;]+;/g, "");
// Module CSS is emitted by esbuild; actual global sheets precede it, then authoritative tokens.
css += `\n@font-face{font-family:QA-Geist;font-weight:100 900;src:url(data:font/woff2;base64,${readFileSync("node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2").toString("base64")})}\n`;
css +=
  "\n:root{--font-geist-sans:QA-Geist;--font-geist-mono:monospace;}\n" +
  readFileSync(out + "/app.css", "utf8") +
  "\n" +
  readFileSync("src/app/aurora.css", "utf8") +
  "\n" +
  readFileSync("src/components/workspace-renewal.css", "utf8") +
  "\n" +
  readFileSync("src/app/dashboard/talk-to-alex.css", "utf8") +
  "\n" +
  readFileSync("src/app/dashboard/employees.css", "utf8") +
  "\n" +
  readFileSync("src/app/dashboard/automations.css", "utf8") +
  "\n" +
  readFileSync("src/app/dashboard/connected-apps.css", "utf8");
writeFileSync(out + "/qa.css", css);
let storedWorkflow;
const proposed = {
  name: "Morning inbox brief",
  execution: "agent",
  approvalMode: "manual",
  purpose: "Prepare a summary of important emails.",
  originalObjective: "Review the inbox",
  instructions: [],
  accounts: [],
  employeeId: agent.id,
  trigger: "manual",
  retries: 2,
  steps: [
    {
      name: "Read important emails",
      employeeId: agent.id,
      toolkit: "gmail",
      instruction: "Read recent important email and summarize it.",
      arguments: {},
      approval: true,
    },
  ],
};
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path.startsWith("/api/")) {
    res.setHeader("Content-Type", "application/json");
    if (path === "/api/workflows") {
      if (req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const command = JSON.parse(body);
        if (command.action === "propose") {
          res.end(JSON.stringify(proposed));
          return;
        }
        if (command.action === "save")
          storedWorkflow = {
            id: "fixture-workflow",
            name: command.definition.name,
            status: "draft",
            version: 1,
            next_at: null,
            definition: JSON.stringify(command.definition),
            employee_id: agent.id,
            user_id: "qa",
          };
        if (command.action === "activate" && storedWorkflow)
          storedWorkflow.status = "active";
        res.end(JSON.stringify({ id: "fixture-workflow" }));
        return;
      }
      res.end(
        JSON.stringify({
          ...fixture,
          workflows: storedWorkflow ? [storedWorkflow] : [],
        }),
      );
      return;
    }
    res.end(JSON.stringify(path === "/api/agents" ? [agent] : fixture));
    return;
  }
  if (path === "/app.js" || path === "/qa.css") {
    res.setHeader(
      "Content-Type",
      path.endsWith("js") ? "text/javascript" : "text/css",
    );
    res.end(readFileSync(out + path));
    return;
  }
  if (path === "/auvantra-mark.svg") {
    res.setHeader("Content-Type", "image/svg+xml");
    res.end(readFileSync("public/auvantra-mark.svg"));
    return;
  }
  if (path === "/alex-avatar.jpg") {
    res.setHeader("Content-Type", "image/jpeg");
    res.end(readFileSync("public/alex-avatar.jpg"));
    return;
  }
  res.setHeader("Content-Type", "text/html");
  res.end(
    '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/qa.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
  );
});
await new Promise((r) => server.listen(4319, "127.0.0.1", r));
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const page = await browser.newPage({ reducedMotion: "reduce" });
await page.addInitScript(() => localStorage.removeItem("agentos-theme"));
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const report = [];
try {
  for (const width of process.env.QA_QUICK || process.env.QA_BUILDER
    ? []
    : [1440, 1366, 390]) {
    await page.setViewportSize({
      width,
      height: width === 1366 ? 768 : width === 1440 ? 900 : 844,
    });
    for (const route of [
      "overview",
      "chat",
      "agents",
      "profile",
      "workflows",
      "automations",
      "integrations",
      "billing",
      "settings",
    ]) {
      await page.goto("http://127.0.0.1:4319/dashboard/" + route);
      await page.waitForTimeout(450);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      );
      const narrowHeading = await page
        .locator(
          ".page-heading h1,.jobs-heading h1,.wf-header h1,.integrations-heading h1,.billing-heading h1,.ao-page-intro h1",
        )
        .evaluateAll((items) =>
          items.some((el) => el.getBoundingClientRect().width < 160),
        );
      const scroll = await page.locator(".ao-content").evaluate((el) => ({
        vertical: el.scrollHeight - el.clientHeight,
        horizontal: el.scrollWidth - el.clientWidth,
      }));
      report.push({ route, width, overflow, narrowHeading, scroll });
      await page.screenshot({
        path: `${out}/${route}-${width}.png`,
        fullPage: true,
      });
    }
  }
  if (!process.env.QA_BUILDER) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("http://127.0.0.1:4319/dashboard/agents");
    await page
      .getByRole("button", { name: "Add employee", exact: true })
      .click();
    await page.getByRole("dialog").waitFor();
    await page.locator("[name=name]").fill("QA teammate");
    await page
      .locator("[name=instructions]")
      .fill("Research approved sources and prepare a summary.");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.screenshot({ path: out + "/employee-after-next.png" });
    await page
      .getByRole("button", { name: "Create employee", exact: true })
      .waitFor();
    await page.screenshot({ path: out + "/employee-creation.png" });
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("dialog").count(), 0);
    await page.getByRole("button", { name: "Use dark theme" }).click();
    await page.waitForTimeout(250);
    await page.screenshot({ path: out + "/dark-employees.png" });
    assert.equal(
      await page.locator(".aurora").getAttribute("data-theme"),
      "dark",
    );
    await page.getByRole("button", { name: "Use light theme" }).click();
    await page.goto("http://127.0.0.1:4319/dashboard/overview?empty");
    await page.screenshot({ path: out + "/zero-employees.png" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page.getByRole("menu").waitFor();
    await page.screenshot({ path: out + "/mobile-menu.png" });
    await page.keyboard.press("Escape");

    const jobBase = {
      employee_id: agent.id,
      objective: "Prepare the weekly operations summary",
      mode: "review",
      state: {},
      definition: { limits: { externalActions: 10 } },
      created_at: "2026-12-01T12:00:00Z",
      updated_at: "2026-12-02T12:00:00Z",
      tool_calls: 0,
      model_calls: 0,
      external_actions: 0,
      runtime_ms: 0,
      attempts: 0,
      cursor: 0,
      error: null,
    };
    const populatedJobs = [
      "running",
      "waiting_approval",
      "completed",
      "failed",
      "cancelled",
    ].map((status, i) => ({
      ...jobBase,
      id: "qa-job-" + i,
      status,
      objective: jobBase.objective + " " + (i + 1),
      state:
        status === "waiting_approval"
          ? {
              pendingHash: "qa-hash",
              pending: {
                toolkit: "gmail",
                tool: "GMAIL_SEND_EMAIL",
                accountId: "qa-account",
                args: {
                  recipient: "qa@example.invalid",
                  subject: "Weekly summary",
                  body: "A test message for UI verification only.",
                },
              },
            }
          : {},
      error:
        status === "failed" ? "The connected account needs attention." : null,
    }));
    await page.route("**/api/jobs", (route) =>
      route.fulfill({
        json: {
          ...fixture,
          jobs: populatedJobs,
          events: [
            {
              id: 1,
              job_id: "qa-job-0",
              kind: "running",
              message: "Preparing the requested summary.",
              created_at: "2026-12-02T12:00:00Z",
            },
          ],
        },
      }),
    );
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("http://127.0.0.1:4319/dashboard/workflows");
    await page.getByLabel("Filter jobs by status").selectOption("completed");
    assert.equal(await page.locator(".jobs-list>button").count(), 1);
    await page.getByLabel("Filter jobs by status").selectOption("review");
    await page.locator(".jobs-list>button").click();
    await page.locator(".jobs-review").waitFor();
    await page.screenshot({ path: out + "/job-approval.png", fullPage: true });
    await page
      .getByRole("button", { name: "Back to work inbox", exact: true })
      .click();
    await page.getByLabel("Search jobs").fill("no matching task");
    assert.equal(await page.locator(".jobs-list>button").count(), 0);
    await page.goto("http://127.0.0.1:4319/dashboard/overview");
    await page.waitForTimeout(350);
    await page.screenshot({
      path: out + "/workspace-populated.png",
      fullPage: true,
    });
    await page.goto("http://127.0.0.1:4319/dashboard/chat");
    await page
      .getByRole("button", { name: "Browse conversation history" })
      .click();
    await page.getByRole("dialog").waitFor();
    await page.screenshot({ path: out + "/chat-history.png" });
    await page.keyboard.press("Escape");

    await page.route("**/api/integrations**", (route) =>
      route.fulfill({
        json: {
          ...fixture,
          agents: Array.from({ length: 18 }, (_, i) => ({
            ...agent,
            id: `qa-agent-${i}`,
            name: i === 0 ? "Alex" : `Teammate ${i + 1}`,
          })),
          apps: [
            {
              slug: "gmail",
              name: "Gmail",
              description: "Email for your team.",
            },
          ],
          accounts: [
            {
              id: "qa-account",
              slug: "gmail",
              status: "ACTIVE",
              label: "QA account",
            },
          ],
          connected: ["gmail"],
          total: 1,
        },
      }),
    );
    await page.goto("http://127.0.0.1:4319/dashboard/integrations");
    await page
      .getByRole("button", { name: "Manage Gmail", exact: true })
      .click();
    await page.getByRole("dialog").waitFor();
    const permissionScroll = await page
      .locator(".integration-dialog-body")
      .evaluate((el) => ({
        scrollable: el.scrollHeight > el.clientHeight,
        maxScroll: el.scrollHeight - el.clientHeight,
      }));
    assert.ok(
      permissionScroll.scrollable && permissionScroll.maxScroll > 0,
      "Connected app employee permissions scroll independently",
    );
    await page.screenshot({ path: out + "/integration-permissions.png" });
    await page.setViewportSize({ width: 390, height: 740 });
    await page.screenshot({
      path: out + "/integration-permissions-mobile.png",
    });
    await page.keyboard.press("Escape");
    await page.goto("http://127.0.0.1:4319/dashboard/automations");
    await page.getByRole("button", { name: "Create workflow" }).click();
    await page.getByLabel("Describe a process").waitFor();
    await page.screenshot({
      path: out + "/automation-creation.png",
      fullPage: true,
    });
    await page.goto("http://127.0.0.1:4319/dashboard/login");
    await page.screenshot({
      path: out + "/authentication.png",
      fullPage: true,
    });
    for (const route of ["chat", "workflows", "automations"]) {
      await page.setViewportSize({ width: 390, height: 740 });
      await page.goto("http://127.0.0.1:4319/dashboard/" + route);
      await page.waitForTimeout(250);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      );
      assert.equal(overflow, false, `${route} fits a phone viewport`);
      await page.screenshot({
        path: `${out}/${route}-final-mobile.png`,
        fullPage: true,
      });
    }
  }
  await page.route("**/api/integrations**", (route) =>
    route.fulfill({
      json: {
        ...fixture,
        apps: [
          {
            slug: "gmail",
            name: "Gmail",
            description: "Email for your team",
            categories: ["Communication"],
          },
        ],
        connected: ["gmail"],
        accounts: [{ id: "qa-account", slug: "gmail", status: "ACTIVE" }],
      },
    }),
  );
  // Complete the real builder against isolated proposal/save/activate endpoints.
  for (const [width, height] of [
    [1366, 768],
    [1440, 900],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto("http://127.0.0.1:4319/dashboard/automations");
    await page
      .getByRole("button", { name: "Create workflow", exact: true })
      .click();
    await page
      .getByLabel("Describe a process")
      .fill("Summarize important email every morning for my review.");
    await page
      .getByRole("button", { name: "Generate workflow", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Edit steps", exact: true })
      .waitFor();
    await page.screenshot({ path: `${out}/builder-review-${width}.png` });
    await page.getByRole("button", { name: "Edit steps", exact: true }).click();
    await page
      .getByLabel("Step name", { exact: true })
      .fill("Read and summarize important email");
    await page.getByRole("button", { name: "Add step", exact: true }).click();
    await page
      .getByRole("button", { name: "Move step 2 up", exact: true })
      .click();
    // The footer remains reachable after a long editor.
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.screenshot({ path: `${out}/builder-config-${width}.png` });
    console.log(
      "builder stage",
      await page.locator(".wf-editor").getAttribute("data-stage"),
    );
    await page.getByLabel("Trigger", { exact: true }).selectOption("scheduled");
    await page.getByLabel("Timezone", { exact: true }).fill("America/New_York");
    await page
      .getByLabel("Schedule frequency", { exact: true })
      .selectOption("weekly");
    await page
      .getByLabel("Hour (selected timezone)", { exact: true })
      .fill("8");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(
      await page
        .getByLabel("Hour (selected timezone)", { exact: true })
        .inputValue(),
      "8",
    );
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.screenshot({ path: `${out}/builder-final-${width}.png` });
    await page
      .getByRole("button", { name: "Create and activate", exact: true })
      .click();
    await page
      .getByRole("region", { name: "Workflow editor" })
      .waitFor({ state: "detached" });
    assert.equal(storedWorkflow.status, "active");
    assert.equal(JSON.parse(storedWorkflow.definition).schedule.hour, 8);
    report.push({
      flow: "workflow-generated-edited-scheduled-activated",
      width,
      passed: true,
    });
  }
  const conversations = [
    {
      id: "qa-conversation",
      agent_id: agent.id,
      title: "Operations planning",
      updated_at: new Date().toISOString(),
    },
  ];
  const messages = Array.from({ length: 40 }, (_, i) => ({
    id: `message-${i}`,
    role: i % 2 ? "assistant" : "user",
    content:
      i % 2
        ? "## Progress update\n\nReviewed the requested information. Here is a clear summary of the findings and next steps.\n\n- Review the report\n- Confirm the proposed next action"
        : "Help me review the latest operations work and prepare a clear summary.",
  }));
  await page.route("**/api/chat**", (route) =>
    route.fulfill({ json: { conversations, messages } }),
  );
  for (const [width, height] of [
    [1366, 768],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto("http://127.0.0.1:4319/dashboard/chat");
    await page
      .getByRole("button", { name: "Browse conversation history" })
      .click();
    await page.locator(".ac-history-open").first().click();
    await page.locator(".ac-message").last().waitFor();
    const box = await page.locator(".ac-composer").boundingBox();
    assert.ok(
      box.y >= 0 && box.y + box.height <= height,
      "Chat composer stays within viewport",
    );
    const body = page.locator(".ac-body");
    assert.ok(await body.evaluate((el) => el.scrollHeight > el.clientHeight));
    await body.evaluate((el) => (el.scrollTop = 0));
    await page.screenshot({ path: `${out}/chat-long-${width}.png` });
    await page
      .getByRole("button", { name: "New conversation", exact: true })
      .click();
    assert.equal(await page.locator(".ac-message").count(), 0);
    report.push({
      flow: "long-chat-history-and-new-conversation",
      width,
      passed: true,
    });
  }
  await page.unroute("**/api/chat**");
  // Marketplace with real category/search behaviors and a paginated catalog.
  const catalogApps = [
    ["gmail", "Gmail", "Email and communication", "Communication"],
    ["monday", "Monday.com", "Plan projects and manage tasks", "Productivity"],
    ["googledrive", "Google Drive", "Files and storage for your team", "Files"],
    ["slack", "Slack", "Team communication and updates", "Communication"],
    ["notion", "Notion", "Documents and shared knowledge", "Productivity"],
    ["github", "GitHub", "Issues and development workflows", "Development"],
  ].map(([slug, name, description, category]) => ({
    slug,
    name,
    description,
    categories: [category],
  }));
  await page.unroute("**/api/integrations**");
  await page.route("**/api/integrations**", (r) =>
    r.fulfill({
      json: {
        ...fixture,
        apps: catalogApps,
        total: 6,
        connected: ["gmail"],
        accounts: [{ id: "qa-account", slug: "gmail", status: "ACTIVE" }],
      },
    }),
  );
  for (const [width, height] of [
    [1366, 768],
    [1440, 900],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto("http://127.0.0.1:4319/dashboard/integrations");
    await page
      .getByRole("button", { name: "Manage Gmail", exact: true })
      .waitFor();
    assert.equal(await page.locator(".integration-card").count(), 5);
    await page.screenshot({ path: `${out}/marketplace-${width}.png` });
    await page.getByRole("button", { name: "Next", exact: true }).click();
    assert.equal(await page.locator(".integration-card").count(), 1);
    await page.getByLabel("Search integrations").fill("Slack");
    assert.equal(await page.locator(".integration-card").count(), 1);
    await page.getByLabel("Search integrations").fill("");
    const navBefore = await page
      .getByRole("navigation", { name: "Workspace navigation", includeHidden: true })
      .boundingBox();
    await page
      .locator(".ao-content")
      .evaluate((el) => (el.scrollTop = el.scrollHeight));
    const navAfter = await page
      .getByRole("navigation", { name: "Workspace navigation", includeHidden: true })
      .boundingBox();
    if (navBefore) assert.equal(navBefore.y, navAfter.y);
    report.push({
      flow: "marketplace-search-pagination-navbar",
      width,
      passed: true,
    });
  }
  // Every main screen in dark mode, including portalled menu/dialog tokens.
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const route of [
    "overview",
    "chat",
    "agents",
    "workflows",
    "automations",
    "integrations",
    "billing",
    "settings",
  ]) {
    await page.goto("http://127.0.0.1:4319/dashboard/" + route);
    await page.getByRole("button", { name: "Use dark theme" }).click();
    await page.screenshot({ path: `${out}/${route}-dark.png` });
    await page.getByRole("button", { name: "Use light theme" }).click();
  }
  writeFileSync(
    out + "/report.json",
    JSON.stringify({ report, errors }, null, 2),
  );
  console.log(JSON.stringify({ report, errors }, null, 2));
  assert.equal(errors.length, 0, "Browser runtime errors");
  assert.equal(
    report.filter((r) => r.narrowHeading).length,
    0,
    "Readable page headings",
  );
  assert.equal(
    report.filter((r) => r.overflow).length,
    0,
    "Horizontal overflow",
  );
} catch (error) {
  await page.screenshot({ path: out + "/failure.png" });
  console.log((await page.locator("body").innerText()).slice(-4500));
  throw error;
} finally {
  await browser.close();
  server.close();
}
