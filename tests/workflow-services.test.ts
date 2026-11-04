import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { savePermission } from "../src/lib/integration-permissions";
import type { Viewer } from "../src/lib/types";
import { createHmac, randomUUID } from "node:crypto";
import { Composio } from "@composio/core";
const bundled = build({
  entryPoints: ["src/lib/workflows/services.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  plugins: [
    {
      name: "workflow-service-fixtures",
      setup(b) {
        b.onResolve(
          {
            filter:
              /^(server-only|\.\.\/composio|\.\.\/gemini|\.\.\/db|@supabase\/supabase-js)$/,
          },
          (args) => ({ path: args.path, namespace: "fixture" }),
        );
        b.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
          loader: "js",
          contents:
            args.path === "server-only"
              ? ""
              : args.path === "../composio"
                ? "export const getComposio=()=>globalThis.__wfComposio; export const composioUserId=u=>`agentos:${u.orgId}:${u.id}`;"
                : args.path === "../db"
                  ? "export const db=()=>globalThis.__wfDatabase;"
                  : args.path === "../gemini"
                    ? "export const geminiConfig=async()=>globalThis.__wfGemini;"
                    : "export const createClient=()=>({});",
        }));
      },
    },
  ],
}).then((r) => r.outputFiles[0].text);
const modulePromise = bundled.then((source) => {
  const module = { exports: {} };
  new Function("require", "module", "exports", source)(
    createRequire(path.resolve("tests/workflow-services.test.ts")),
    module,
    module.exports,
  );
  return module.exports as Record<string, (...args: any[]) => any>;
});
const user: Viewer = {
  id: "u",
  orgId: "o",
  role: "owner",
  name: "Owner",
  email: "",
};
function setup() {
  const state = globalThis as typeof globalThis & {
    __wfComposio: unknown;
    __wfDatabase: DatabaseSync;
    __wfGemini: unknown;
  };
  const db = new DatabaseSync(":memory:");
  state.__wfDatabase = db;
  const calls: unknown[] = [];
  const authId = randomUUID();
  let active = true;
  const tool = {
    slug: "GITHUB_LIST_REPOSITORIES",
    name: "List repositories",
    toolkit: { slug: "github" },
    version: "20261001_00",
    inputParameters: {
      type: "object",
      properties: { limit: { type: "number" } },
    },
  };
  const sdk = {
    connectedAccounts: {
      list: async (options: unknown) => {
        calls.push({ accounts: options });
        return {
          items: active
            ? [
                {
                  id: "account",
                  authConfig: { id: authId },
                  toolkit: { slug: "github" },
                  status: "ACTIVE",
                  isDisabled: false,
                },
              ]
            : [],
        };
      },
    },
    tools: {
      getRawComposioToolBySlug: async () => tool,
      getRawComposioTools: async () => [tool],
    },
    getClient: () => ({
      withOptions: (options: unknown) => {
        calls.push({ options });
        return {
          tools: {
            execute: async (slug: string, args: unknown, opts: unknown) => {
              calls.push({ slug, args, opts });
              return {
                successful: true,
                data: { items: [{ name: "provider repository" }] },
                log_id: "log-real",
              };
            },
          },
        };
      },
    }),
  };
  state.__wfComposio = sdk;
  state.__wfGemini = {
    model: "managed-test-model",
    client: {
      models: {
        generateContent: async () => ({
          text: JSON.stringify({ argumentsJson: JSON.stringify({ limit: 5 }) }),
        }),
      },
    },
  };
  const database = {
    from: (table: string) => {
      calls.push({ table });
      const query = {
        select: () => query,
        eq: () => query,
        is: () => query,
        single: async () => ({
          data:
            table === "organization_members"
              ? { role: "owner" }
              : { status: "active", tool_limit: 20 },
          error: null,
        }),
      };
      return query;
    },
  };
  const step = {
    name: "List repositories",
    employeeId: "employee",
    toolkit: "github",
    tool: tool.slug,
    instruction: "List repositories",
    arguments: { limit: 5 },
    approval: false,
  };
  return {
    state,
    db,
    calls,
    sdk,
    tool,
    database,
    step,
    disconnect: () => {
      active = false;
    },
  };
}
test("real Composio adapter uses tenant identity, exact account/version and disables write transport retries", async () => {
  const mod = await modulePromise;
  const f = setup();
  const services = mod.workflowServices(f.database);
  const signal = AbortSignal.timeout(5000);
  const action = await services.prepare(user, f.step, {}, signal);
  await services.authorize(user, f.step, action, signal);
  const result = await services.execute(user, action, signal);
  assert.equal(result.successful, true);
  assert.equal(result.logId, "log-real");
  assert.equal(result.evidence.integration, "github");
  assert.equal(result.evidence.accountId, "account");
  assert.equal(result.evidence.action, action.tool);
  assert.equal(result.evidence.version, action.version);
  assert.equal(result.evidence.write, false);
  assert.equal(result.evidence.logId, "log-real");
  assert.deepEqual(result.data, { items: [{ name: "provider repository" }] });
  assert.match(JSON.stringify(result.data), /provider repository/);
  const executed = f.calls.find(
    (c) => c && typeof c === "object" && "slug" in c,
  ) as { args: Record<string, unknown> };
  assert.equal(executed.args.user_id, "agentos:o:u");
  assert.equal(executed.args.connected_account_id, "account");
  assert.equal(executed.args.version, "20261001_00");
  assert.deepEqual(executed.args.arguments, { limit: 5 });
  assert.ok(
    f.calls.some((c) => JSON.stringify(c) === '{"options":{"maxRetries":0}}'),
  );
});
test("adapter enforces block, read-only, ask, automatic, mandatory sensitivity and account revocation", async () => {
  const mod = await modulePromise;
  const f = setup();
  const services = mod.workflowServices(f.database);
  const signal = AbortSignal.timeout(5000);
  savePermission(f.db, user, "account", "employee", "block");
  await assert.rejects(
    () => services.prepare(user, f.step, {}, signal),
    /authorized connections/,
  );
  f.tool.slug = "GITHUB_CREATE_ISSUE";
  f.step.tool = f.tool.slug;
  savePermission(f.db, user, "account", "employee", "read");
  const write = await services.prepare(user, f.step, {}, signal);
  await assert.rejects(
    () => services.authorize(user, f.step, write, signal),
    /permission/,
  );
  savePermission(f.db, user, "account", "employee", "ask");
  assert.equal(
    (await services.prepare(user, f.step, {}, signal)).approval,
    true,
  );
  savePermission(f.db, user, "account", "employee", "allow");
  assert.equal(
    (await services.prepare(user, f.step, {}, signal)).approval,
    false,
  );
  for (const slug of [
    "GUSTO_SUBMIT_PAYROLL",
    "QUICKBOOKS_CREATE_PAYMENT",
    "GMAIL_SEND_EMAIL",
    "GITHUB_DELETE_REPOSITORY",
    "HR_UPDATE_EMPLOYEE",
  ])
    assert.equal(mod.mandatoryApproval(slug), true);
  f.disconnect();
  await assert.rejects(
    () => services.authorize(user, f.step, write, signal),
    /active account/,
  );
});
test("adapter rejects unsuccessful tool responses and secret-bearing arguments and redacts outputs", async () => {
  const mod = await modulePromise;
  const f = setup();
  const services = mod.workflowServices(f.database);
  const signal = AbortSignal.timeout(5000);
  f.step.arguments = { api_key: "do-not-store" } as never;
  await assert.rejects(
    () => services.prepare(user, f.step, {}, signal),
    /Credentials/,
  );
  assert.deepEqual(
    mod.scrub({
      name: "Safe",
      access_token: "secret",
      nested: { password: "secret", count: 1 },
    }),
    { name: "Safe", nested: { count: 1 } },
  );
  f.sdk.getClient = (() => ({
    withOptions: () => ({
      tools: {
        execute: async () => ({
          successful: false,
          error: "provider failed",
          data: null,
        }),
      },
    }),
  })) as never;
  await assert.rejects(
    () => services.execute(user, { write: false }, signal),
    /did not confirm/,
  );
});
test("worker authorization reads authoritative Supabase membership and live employee budgets", async () => {
  const mod = await modulePromise;
  const f = setup();
  const services = mod.workflowServices(f.database);
  const verified = await services.identity({ org_id: "o", user_id: "u" });
  assert.equal(verified.orgId, "o");
  await services.employee(user, "employee", 2);
  assert.ok(
    f.calls.some((c) => JSON.stringify(c).includes("organization_members")),
  );
});
test("SDK webhook verification rejects forged and stale deliveries and normalizes account identity", async () => {
  const sdk = new Composio({
    apiKey: "test-no-network",
    allowTracking: false,
    disableVersionCheck: true,
  });
  const id = "msg_test",
    timestamp = String(Math.floor(Date.now() / 1000)),
    secret = "test-only-signing-secret";
  const payload = JSON.stringify({
    id: "event_1",
    timestamp: new Date().toISOString(),
    type: "composio.trigger.message",
    metadata: {
      log_id: "log_1",
      trigger_slug: "GITHUB_NEW_REPO",
      trigger_id: "trigger_1",
      connected_account_id: "account_1",
      auth_config_id: "auth_1",
      user_id: "agentos:o:u",
    },
    data: { name: "Fixture repository" },
  });
  const signature =
    "v1," +
    createHmac("sha256", secret)
      .update(`${id}.${timestamp}.${payload}`)
      .digest("base64");
  const verified = await sdk.triggers.verifyWebhook({
    id,
    timestamp,
    payload,
    signature,
    secret,
  });
  assert.equal(verified.payload.userId, "agentos:o:u");
  assert.equal(verified.payload.metadata.connectedAccount.id, "account_1");
  assert.equal(verified.payload.id, "trigger_1");
  await assert.rejects(() =>
    sdk.triggers.verifyWebhook({
      id,
      timestamp,
      payload: payload + " ",
      signature,
      secret,
    }),
  );
  await assert.rejects(() =>
    sdk.triggers.verifyWebhook({
      id,
      timestamp: "1",
      payload,
      signature,
      secret,
    }),
  );
});

test("chat policy also requires explicit review for financial and employee-data mutations", async () => {
  const { requiresSensitiveConfirmation } =
    await import("../src/lib/tool-approval");
  for (const tool of [
    "GUSTO_SUBMIT_PAYROLL",
    "QUICKBOOKS_TRANSFER_FUNDS",
    "HR_UPDATE_EMPLOYEE",
    "GITHUB_DELETE_REPOSITORY",
    "GMAIL_SEND_EMAIL",
  ])
    assert.equal(requiresSensitiveConfirmation(tool), true);
  assert.equal(
    requiresSensitiveConfirmation("GITHUB_LIST_REPOSITORIES"),
    false,
  );
});

test("oversized provider responses are explicitly marked partial", async () => {
  const mod = await modulePromise;
  const f = setup();
  f.sdk.getClient = (() => ({
    withOptions: () => ({
      tools: {
        execute: async () => ({
          successful: true,
          data: {
            items: Array.from({ length: 101 }, (_, i) => ({
              name: `record-${i}`,
            })),
          },
          log_id: "large-read",
        }),
      },
    }),
  })) as never;
  const result = await mod
    .workflowServices(f.database)
    .execute(
      user,
      { tool: "GITHUB_LIST_REPOSITORIES", args: {}, write: false },
      AbortSignal.timeout(5000),
    );
  assert.equal(result.truncated, true);
  assert.equal(result.data.items.length, 100);
  assert.match(result.presentation.notice, /Partial result/);
});

test("parameter generation uses the managed Gemini client and validates JSON arguments", async () => {
  const mod = await modulePromise;
  const f = setup();
  f.step.arguments = {} as never;
  const action = await mod
    .workflowServices(f.database)
    .prepare(user, f.step, { previousSteps: [] }, AbortSignal.timeout(5000));
  assert.deepEqual(action.args, { limit: 5 });
  assert.equal(action.version, "20261001_00");
});

test("workflow proposals transport mixed condition values as JSON and validate decoded conditions", async () => {
  const mod = await modulePromise;
  const f = setup();
  const employeeId = "11111111-1111-4111-8111-111111111111";
  const step = {
    name: "List repositories",
    employeeId,
    toolkit: "github",
    instruction: "List repositories",
    argumentsJson: "{}",
    approval: false,
  };
  let equalsJson = "true";
  let requiredApps: string[] = [];
  f.state.__wfGemini = {
    model: "managed-test-model",
    client: {
      models: {
        generateContent: async (request: any) => {
          assert.doesNotMatch(
            JSON.stringify(request.config.responseJsonSchema),
            /"maxItems":/,
            "array bounds must be validated locally, not sent to Gemini",
          );
          if (request.config.responseJsonSchema.properties.complete)
            return {
              text: JSON.stringify({
                complete: true,
                omissions: [],
                missingApps: [],
              }),
            };
          const condition =
            request.config.responseJsonSchema.properties.steps.items.properties
              .condition;
          assert.equal(condition.properties.equals, undefined);
          assert.equal(condition.properties.equalsJson.type, "string");
          return {
            text: JSON.stringify({
              name: "Repository workflow",
              requiredApps,
              employeeId,
              trigger: "manual",
              steps: [
                step,
                {
                  ...step,
                  condition: { step: 0, path: "successful", equalsJson },
                },
              ],
            }),
          };
        },
      },
    },
  };
  for (const value of [true, 5, "ready", null]) {
    equalsJson = JSON.stringify(value);
    const proposed = await mod.proposeWorkflow(
      "List repositories",
      employeeId,
      ["github"],
    );
    assert.equal(proposed.steps[1].condition.equals, value);
    assert.deepEqual(proposed.steps[0].arguments, {});
  }
  requiredApps = Array(21).fill("github");
  await assert.rejects(
    () => mod.proposeWorkflow("List repositories", employeeId, ["github"]),
    /invalid workflow response/,
  );
  requiredApps = [];
  equalsJson = '{"unsupported":"object"}';
  await assert.rejects(() =>
    mod.proposeWorkflow("List repositories", employeeId, ["github"]),
  );
});

test("planning rejects incomplete coverage and reports missing integrations instead of saving partial work", async () => {
  const mod = await modulePromise;
  const f = setup();
  const employeeId = "11111111-1111-4111-8111-111111111111";
  let missing = false;
  f.state.__wfGemini = {
    model: "managed-test-model",
    client: {
      models: {
        generateContent: async (r: any) => ({
          text: JSON.stringify(
            r.config.responseJsonSchema.properties.complete
              ? {
                  complete: false,
                  omissions: ["Reply and create follow-up tasks"],
                  missingApps: [],
                }
              : {
                  name: "Incomplete inbox job",
                  employeeId,
                  trigger: "manual",
                  requiredApps: missing ? ["gmail", "monday"] : ["gmail"],
                  steps: [
                    {
                      name: "Read",
                      employeeId,
                      toolkit: "gmail",
                      instruction: "Read messages",
                      argumentsJson: "{}",
                    },
                  ],
                },
          ),
        }),
      },
    },
  };
  await assert.rejects(
    () =>
      mod.proposeWorkflow("Read email, reply and create tasks", employeeId, [
        "gmail",
      ]),
    /clarification.*Reply/,
  );
  missing = true;
  await assert.rejects(
    () =>
      mod.proposeWorkflow("Read email, reply and create tasks", employeeId, [
        "gmail",
      ]),
    /Connect.*monday/,
  );
});

test("workflow discovery falls back from empty business-sentence search to ranked app metadata", async () => {
  const mod = await modulePromise;
  const f = setup();
  const requests: any[] = [];
  f.sdk.tools.getRawComposioTools = (async (query: any) => {
    requests.push(query);
    if (query.search) return [];
    return [
      {
        slug: "GMAIL_DELETE_MESSAGE",
        name: "Delete message",
        toolkit: { slug: "gmail" },
      },
      {
        slug: "GMAIL_FETCH_EMAILS",
        name: "Fetch emails",
        description: "Search emails with Gmail query",
        toolkit: { slug: "gmail" },
      },
      {
        slug: "GITHUB_SEARCH_CODE",
        name: "Search emails",
        toolkit: { slug: "github" },
      },
    ];
  }) as never;
  const tools = await mod.discoverWorkflowTools(
    "gmail",
    "Search for recent emails from infusion201@gmail.com regarding exam grades.",
    AbortSignal.timeout(5000),
  );
  assert.equal(tools[0].slug, "GMAIL_FETCH_EMAILS");
  assert.ok(tools.every((t: any) => t.toolkit.slug === "gmail"));
  assert.equal(requests.length, 2);
  assert.equal(requests[1].search, undefined);
  assert.equal(requests[1].limit, 200);
});

test("workflow discovery limits candidates and does not fetch the app catalog for matching searches", async () => {
  const mod = await modulePromise;
  const f = setup();
  let calls = 0;
  f.sdk.tools.getRawComposioTools = (async () => {
    calls++;
    return Array.from({ length: 25 }, (_, i) => ({
      slug: `GMAIL_FETCH_${i}`,
      name: "Fetch emails",
      toolkit: { slug: "gmail" },
    }));
  }) as never;
  const tools = await mod.discoverWorkflowTools(
    "gmail",
    "Fetch emails",
    AbortSignal.timeout(5000),
  );
  assert.equal(tools.length, 12);
  assert.equal(calls, 1);
});

test("prepared Gmail reply does not append an unreviewed signature to the approved content", async () => {
  const mod = await modulePromise;
  const f = setup();
  f.tool.slug = "GMAIL_REPLY_TO_THREAD";
  f.tool.inputParameters = {
    type: "object",
    properties: {
      include_signature: { type: "boolean", default: true },
      thread_id: { type: "string" },
      recipient_email: { type: "string" },
      message_body: { type: "string" },
    },
  } as never;
  f.step.tool = f.tool.slug;
  f.step.arguments = {
    thread_id: "observed-thread",
    recipient_email: "customer@example.test",
    message_body: "Reviewed body",
  } as never;
  const action = await mod
    .workflowServices(f.database)
    .prepare(user, f.step, {}, AbortSignal.timeout(5000));
  assert.equal(action.args.include_signature, false);
  assert.equal(action.args.message_body, "Reviewed body");
});

test("semantic processing retries invalid structured data and validates the actual output", async () => {
  const f = setup();
  const module = await modulePromise;
  let attempts = 0;
  let metered = 0;
  (globalThis as any).__wfGemini.client.models.generateContent = async () => ({
    text: JSON.stringify({
      outputJson: JSON.stringify(
        ++attempts === 1 ? { category: 42 } : { category: "bug" },
      ),
    }),
  });
  const service = module.workflowServices(f.database);
  const step = {
    ...f.step,
    processing: {
      operation: "semantic",
      outputSchema: {
        type: "object",
        required: ["category"],
        properties: { category: { type: "string" } },
      },
    },
  };
  assert.deepEqual(
    await service.process(
      step,
      [{ title: "Failure" }],
      AbortSignal.timeout(1000),
      () => metered++,
    ),
    { category: "bug" },
  );
  assert.equal(attempts, 2);
  assert.equal(metered, 2);
});

test("Sheet objectives search values capabilities even when provider search returns metadata candidates", async () => {
  const mod = await modulePromise;
  const f = setup();
  const requests: any[] = [];
  const names = {
    slug: "GOOGLESHEETS_GET_SHEET_NAMES",
    name: "Get sheet names",
    description: "Lists worksheet names",
    toolkit: { slug: "googlesheets" },
  };
  const values = {
    slug: "GOOGLESHEETS_VALUES_GET",
    name: "Get spreadsheet values",
    description: "Returns cell values from a range",
    toolkit: { slug: "googlesheets" },
  };
  f.sdk.tools.getRawComposioTools = (async (query: any) => {
    requests.push(query);
    return query.search ? [names] : [names, values];
  }) as never;
  const tools = await mod.discoverWorkflowTools(
    "googlesheets",
    "Find personalized lead emails in my Google Sheet outreach_leads_1355.csv",
    AbortSignal.timeout(5000),
  );
  assert.equal(tools[0].slug, values.slug);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].search, "read cell values range");
});

test("argument preparation repairs unsupported names once using exact schema constraints before dispatch", async () => {
  const mod = await modulePromise;
  const f = setup();
  f.step.arguments = {} as never;
  const seen: any[] = [];
  f.state.__wfGemini = {
    model: "test",
    client: {
      models: {
        generateContent: async (input: any) => {
          seen.push(JSON.parse(input.contents));
          return {
            text: JSON.stringify({
              argumentsJson: JSON.stringify(
                seen.length === 1 ? { max_results: 5 } : { limit: 5 },
              ),
            }),
          };
        },
      },
    },
  };
  const action = await mod
    .workflowServices(f.database)
    .prepare(user, f.step, {}, AbortSignal.timeout(5000));
  assert.deepEqual(action.args, { limit: 5 });
  assert.equal(seen.length, 2);
  assert.match(seen[1].correctiveConstraints, /unrecognized.*max_results/);
  assert.deepEqual(seen[1].inputSchema.properties, {
    limit: { type: "number" },
  });
  assert.equal(
    f.calls.some((c: any) => c.slug),
    false,
  );
});

test("authorization rejects an obsolete stored write classification before dispatch", async () => {
  const mod = await modulePromise;
  const f = setup();
  const services = mod.workflowServices(f.database);
  const action = await services.prepare(
    user,
    f.step,
    {},
    AbortSignal.timeout(5000),
  );
  assert.equal(action.write, false);
  await assert.rejects(
    () =>
      services.authorize(
        user,
        f.step,
        { ...action, write: true, approval: true },
        AbortSignal.timeout(5000),
      ),
    /obsolete tool safety classification/,
  );
  assert.equal(
    f.calls.some((c: any) => c.slug),
    false,
  );
});

test("a write success without a provider receipt remains uncertain and schema drift invalidates approval", async () => {
  const mod = await modulePromise;
  const f = setup();
  f.sdk.getClient = (() => ({
    withOptions: () => ({
      tools: {
        execute: async () => ({ successful: true, data: { id: "unverified" } }),
      },
    }),
  })) as never;
  const service = mod.workflowServices(f.database);
  await assert.rejects(
    () =>
      service.execute(
        user,
        {
          write: true,
          tool: "GITHUB_CREATE_ISSUE",
          toolkit: "github",
          accountId: "account",
          args: {},
        },
        AbortSignal.timeout(5000),
      ),
    /without a verifiable execution receipt/,
  );
  const action = await service.prepare(
    user,
    f.step,
    {},
    AbortSignal.timeout(5000),
  );
  f.tool.inputParameters = {
    type: "object",
    required: ["limit"],
    properties: { limit: { type: "number" } },
  } as never;
  await assert.rejects(
    () => service.authorize(user, f.step, action, AbortSignal.timeout(5000)),
    /input schema changed/,
  );
});

test("provider parameter rejections retain bounded corrective details for durable replanning", async () => {
  const mod = await modulePromise;
  const f = setup();
  f.sdk.getClient = (() => ({
    withOptions: () => ({
      tools: {
        execute: async () => ({
          successful: false,
          data: { statusCode: 422, error: "limit must be at most 100" },
        }),
      },
    }),
  })) as never;
  await assert.rejects(
    () =>
      mod.workflowServices(f.database).execute(
        user,
        {
          toolkit: "github",
          tool: "GITHUB_LIST_REPOSITORIES",
          accountId: "account",
          version: "v1",
          args: { limit: 500 },
          write: false,
        },
        AbortSignal.timeout(5000),
      ),
    (error: any) => {
      assert.equal(error.diagnostic.kind, "invalid_arguments");
      assert.match(error.diagnostic.message, /limit must be at most 100/);
      return true;
    },
  );
});

test("financial debits, captures and raw execution remain sensitive regardless of tool-name casing", async () => {
  const { requiresSensitiveConfirmation, needsToolApproval } =
    await import("../src/lib/tool-approval");
  for (const slug of [
    "STRIPE_CREATE_CHARGE",
    "PAYPAL_CAPTURE_ORDER",
    "BANK_DEBIT_BALANCE",
    "CUSTOM_EXECUTE_SQL",
    "CUSTOM_HTTP_REQUEST",
    "CUSTOM_RUN_ACTION",
    "GMAIL_SEND_EMAIL",
  ]) {
    assert.equal(requiresSensitiveConfirmation(slug), true);
    assert.equal(requiresSensitiveConfirmation(slug.toLowerCase()), true);
    assert.equal(needsToolApproval(slug.toLowerCase()), true);
  }
  assert.equal(needsToolApproval("custom_get_records"), false);
});

test("payment and workflow-run resource names remain authorized reads while combined financial actions require review", async () => {
  const { needsToolApproval } = await import("../src/lib/tool-approval");
  for (const slug of [
    "STRIPE_LIST_PAYMENTS",
    "STRIPE_RETRIEVE_PAYMENT_INTENT",
    "STRIPE_GET_CHARGE",
    "GITHUB_GET_WORKFLOW_RUN",
  ])
    assert.equal(needsToolApproval(slug), false, slug);
  for (const slug of [
    "CUSTOM_GET_AND_CAPTURE_PAYMENT",
    "CUSTOM_READ_THEN_RUN_ACTION",
    "CUSTOM_READ_AND_PAY_INVOICE",
    "CUSTOM_READ_AND_WRITE_RECORD",
  ])
    assert.equal(needsToolApproval(slug), true, slug);
});
