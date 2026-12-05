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
  readFileSync("src/app/aurora.css", "utf8");
writeFileSync(out + "/qa.css", css);
const server = createServer((req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path.startsWith("/api/")) {
    res.setHeader("Content-Type", "application/json");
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
  for (const width of process.env.QA_QUICK ? [] : [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 });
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
      report.push({ route, width, overflow, narrowHeading });
      await page.screenshot({
        path: `${out}/${route}-${width}.png`,
        fullPage: true,
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("http://127.0.0.1:4319/dashboard/agents");
  await page.getByRole("button", { name: "Add employee", exact: true }).click();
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
          { slug: "gmail", name: "Gmail", description: "Email for your team." },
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
    .getByRole("button", { name: "Manage Gmail account qa-account" })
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
  await page.screenshot({ path: out + "/integration-permissions-mobile.png" });
  await page.keyboard.press("Escape");
  await page.goto("http://127.0.0.1:4319/dashboard/automations");
  await page.getByRole("button", { name: "Create workflow" }).click();
  await page.getByLabel("Describe a process").waitFor();
  await page.screenshot({
    path: out + "/automation-creation.png",
    fullPage: true,
  });
  await page.goto("http://127.0.0.1:4319/dashboard/login");
  await page.screenshot({ path: out + "/authentication.png", fullPage: true });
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
} finally {
  await browser.close();
  server.close();
}
