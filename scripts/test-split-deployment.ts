/** Real production frontend + API processes with local fake Supabase; no cloud writes. */
import { createServer, type ServerResponse } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
const root = process.cwd(),
  directory = mkdtempSync(path.join(tmpdir(), "auvantra-deployment-"));
const source = path.join(directory, "source");
for (const file of [
  "src",
  "public",
  "migrations",
  "scripts",
  "package.json",
  "package-lock.json",
  "next.config.ts",
  "next-env.d.ts",
  "tsconfig.json",
  "postcss.config.mjs",
])
  if (existsSync(path.join(root, file)))
    cpSync(path.join(root, file), path.join(source, file), { recursive: true });
symlinkSync(
  path.join(root, "node_modules"),
  path.join(source, "node_modules"),
  "dir",
);
const uid = "11111111-1111-4111-8111-111111111111",
  org = "22222222-2222-4222-8222-222222222222",
  agent = "33333333-3333-4333-8333-333333333333";
const user = {
  id: uid,
  email: "deployment@example.invalid",
  aud: "authenticated",
  role: "authenticated",
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { name: "Deployment test" },
  created_at: new Date().toISOString(),
};
const b64 = (v: unknown) =>
  Buffer.from(JSON.stringify(v)).toString("base64url");
const unsigned =
  b64({ alg: "HS256", typ: "JWT" }) +
  "." +
  b64({
    sub: uid,
    aud: "authenticated",
    role: "authenticated",
    email: user.email,
    exp: Math.floor(Date.now() / 1000) + 3600,
    iat: Math.floor(Date.now() / 1000),
  });
const token =
  unsigned +
  "." +
  createHmac("sha256", "local-test-only").update(unsigned).digest("base64url");
function json(res: ServerResponse, data: unknown, status = 200) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(data));
}
const fake = createServer((req, res) => {
  const url = new URL(req.url!, "http://local");
  if (url.pathname === "/auth/v1/token")
    return json(res, {
      access_token: token,
      refresh_token: "local-refresh",
      token_type: "bearer",
      expires_in: 3600,
      user,
    });
  if (url.pathname === "/auth/v1/user")
    return req.headers.authorization === `Bearer ${token}`
      ? json(res, user)
      : json(res, { message: "Invalid token" }, 401);
  if (url.pathname === "/auth/v1/logout") return json(res, {});
  let rows: unknown[] = [];
  if (url.pathname === "/rest/v1/organization_members")
    rows = [{ organization_id: org, user_id: uid, role: "owner" }];
  if (url.pathname === "/rest/v1/organizations")
    rows = [
      {
        id: org,
        name: "Deployment workspace",
        owner_id: uid,
        agents_initialized: true,
        demo_plan: "free",
      },
    ];
  if (url.pathname === "/rest/v1/agents")
    rows = [
      {
        id: agent,
        organization_id: org,
        name: "Alex",
        template: "Supervisor",
        instructions: "Help with authorized requests.",
        status: "active",
        tool_limit: 4,
        deleted_at: null,
        created_at: new Date().toISOString(),
        model_config: {},
      },
    ];
  if (url.pathname === "/rest/v1/subscriptions")
    rows = [
      {
        organization_id: org,
        plan_id: "starter",
        price_id: "price_local_starter",
        status: "active",
        period_start: new Date().toISOString(),
        period_end: new Date(Date.now() + 86400000).toISOString(),
      },
    ];
  if (url.pathname === "/rest/v1/billing_plan_catalog")
    rows = [{ id: "starter" }];
  if (url.pathname.startsWith("/rest/v1/rpc/"))
    return json(
      res,
      url.pathname.endsWith("ai_usage_snapshot")
        ? [
            { kind: "work_credits", amount: 50, reserved: 10 },
            { kind: "chat_messages", amount: 2, reserved: 0 },
            { kind: "workflow_runs", amount: 0, reserved: 0 },
          ]
        : null,
    );
  if (url.pathname.startsWith("/rest/v1/"))
    return json(
      res,
      req.headers.accept?.includes("vnd.pgrst.object") ? rows[0] || null : rows,
    );
  return json(res, { message: "Unexpected local test route" }, 404);
});
async function listen(server: ReturnType<typeof createServer>) {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as { port: number }).port;
}
async function port() {
  const s = createServer();
  const p = await listen(s);
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}
const children: ChildProcess[] = [];
function start(args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, {
    cwd: source,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  child.stdout!.on("data", (c) => process.stdout.write(c));
  child.stderr!.on("data", (c) => process.stderr.write(c));
  return child;
}
async function build(env: NodeJS.ProcessEnv) {
  const child = start(
    ["node_modules/next/dist/bin/next", "build", "--webpack"],
    env,
  );
  const code = await new Promise<number | null>((r, j) => {
    child.once("error", j);
    child.once("exit", r);
  });
  assert.equal(code, 0, "Production build failed");
}
async function ready(url: string) {
  for (let i = 0; i < 120; i++) {
    try {
      if (
        (
          await fetch(url, {
            redirect: "manual",
            signal: AbortSignal.timeout(2000),
          })
        ).status === 200
      )
        return;
    } catch {}
    await delay(500);
  }
  throw new Error(`Server did not start: ${url}`);
}
async function main() {
  const fakePort = await listen(fake),
    backendPort = await port(),
    frontendPort = await port();
  const frontendOrigin = `http://127.0.0.1:${frontendPort}`,
    backendOrigin = `http://127.0.0.1:${backendPort}`;
  const env: NodeJS.ProcessEnv = { ...process.env };
  // No .env files are copied and all known provider secrets are removed from the inherited environment.
  for (const key of Object.keys(env))
    if (
      /^(SUPABASE|NEXT_PUBLIC_SUPABASE|GEMINI|COMPOSIO|STRIPE|VERCEL|RAILWAY|AUVANTRA)/.test(
        key,
      )
    )
      delete env[key];
  Object.assign(env, {
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    SUPABASE_URL: `http://127.0.0.1:${fakePort}`,
    SUPABASE_PUBLISHABLE_KEY: "local-public-key",
    SUPABASE_SERVICE_ROLE_KEY: "local-service-key",
    APP_URL: frontendOrigin,
    AGENTOS_DATA_DIR: path.join(directory, "backend-data"),
    BILLING_ENFORCEMENT: "true",
    STRIPE_PRICE_STARTER: "price_local_starter",
    ENABLE_GEMINI: "false",
    AUVANTRA_DEPLOYMENT_TEST: "true",
  });
  const backendEnv = {
    ...env,
    AUVANTRA_RUNTIME_ROLE: "backend",
    NEXT_DIST_DIR: ".next-split-backend",
    BUILD_STANDALONE: "",
  };
  const frontendEnv = {
    ...env,
    AUVANTRA_RUNTIME_ROLE: "frontend",
    NEXT_DIST_DIR: ".next-split-frontend",
    AUVANTRA_BACKEND_ORIGIN: backendOrigin,
    SUPABASE_SERVICE_ROLE_KEY: "",
    AGENTOS_DATA_DIR: path.join(directory, "frontend-must-stay-empty"),
  };
  await build(backendEnv);
  await build(frontendEnv);
  const worker = start(
    [
      "--conditions=react-server",
      "--import",
      "tsx",
      "scripts/workflow-worker.ts",
    ],
    backendEnv,
  );
  const backend = start(
    [
      "node_modules/next/dist/bin/next",
      "start",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(backendPort),
    ],
    backendEnv,
  );
  start(
    [
      "node_modules/next/dist/bin/next",
      "start",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(frontendPort),
    ],
    frontendEnv,
  );
  await Promise.all([
    ready(backendOrigin + "/health/live"),
    ready(frontendOrigin + "/health/live"),
  ]);
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox"],
  });
  try {
    const context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
      }),
      page = await context.newPage();
    assert.equal(
      (await context.request.get(frontendOrigin + "/api/workspace")).status(),
      401,
    );
    const login = await context.request.post(
      frontendOrigin + "/api/auth/login",
      {
        headers: { origin: frontendOrigin },
        data: { email: user.email, password: "Local-test-password-123" },
      },
    );
    assert.equal(login.status(), 200, await login.text());
    assert.ok(
      (await context.cookies()).some((c) => c.name.startsWith("sb-")),
      "Login cookies must cross the rewrite",
    );
    const workspace = await context.request.get(
      frontendOrigin + "/api/workspace",
    );
    assert.equal(workspace.status(), 200, await workspace.text());
    assert.equal((await workspace.json()).viewer.orgId, org);
    console.log(
      "PASS: API proxy preserves login cookies and authenticated workspace access",
    );
    await ready(backendOrigin + "/health");
    assert.equal(
      (await context.request.get(frontendOrigin + "/health")).status(),
      200,
    );
    assert.equal(
      (
        await context.request.get(frontendOrigin + "/unsubscribe/invalid-token")
      ).status(),
      400,
    );
    console.log(
      "PASS: worker readiness, frontend readiness, and public opt-out routing",
    );
    await page.goto(frontendOrigin + "/dashboard");
    await page
      .getByRole("heading", { name: /Good afternoon/ })
      .waitFor({ timeout: 20000 });
    assert.equal(existsSync(frontendEnv.AGENTOS_DATA_DIR), false);
    console.log(
      "PASS: authenticated server-rendered dashboard uses no frontend persistent files",
    );
    const usage = await context.request.get(frontendOrigin + "/api/usage");
    assert.equal(usage.status(), 200);
    assert.equal((await usage.json()).currentPlan, "starter");
    assert.match(usage.headers()["cache-control"], /no-store/);
    assert.equal(usage.headers()["x-vercel-enable-rewrite-caching"], "0");
    console.log(
      "PASS: authenticated usage and external rewrite caching protection",
    );
    const csrf = await context.request.post(
      frontendOrigin + "/api/auth/logout",
      { headers: { origin: "https://attacker.invalid" }, data: {} },
    );
    assert.equal(csrf.status(), 403);
    const redirect = await context.request.get(backendOrigin + "/dashboard", {
      maxRedirects: 0,
    });
    assert.equal(redirect.status(), 307);
    assert.equal(redirect.headers().location, frontendOrigin + "/dashboard");
    console.log(
      "PASS: cross-origin mutations blocked and backend UI redirects to frontend",
    );
    await page.screenshot({ path: path.join(directory, "split-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: path.join(directory, "split-mobile.png"),
      fullPage: true,
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    console.log("PASS: production mobile dashboard fits the viewport");
    const exited = new Promise<void>((r) => backend.once("exit", () => r()));
    backend.kill("SIGTERM");
    await exited;
    assert.ok(
      (await context.request.get(frontendOrigin + "/api/workspace")).status() >=
        500,
    );
    assert.equal(existsSync(frontendEnv.AGENTOS_DATA_DIR), false);
    console.log(
      "PASS: backend outage cannot fall back to isolated frontend storage",
    );
  } finally {
    await browser.close();
  }
}
main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const child of children)
      if (child.exitCode === null) child.kill("SIGTERM");
    fake.closeAllConnections();
    await new Promise<void>((r) => fake.close(() => r()));
    console.log(`Local acceptance artifacts: ${directory}`);
  });
