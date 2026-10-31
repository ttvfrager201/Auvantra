import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
import { jobInput } from "../src/lib/jobs/schema";
const bundled = build({
  entryPoints: ["src/lib/jobs/event-plan.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  plugins: [
    {
      name: "event-fixtures",
      setup(b) {
        b.onResolve(
          {
            filter: /^(server-only|\.\.\/composio|\.\.\/workflows\/services)$/,
          },
          (args) => ({ path: args.path, namespace: "fixture" }),
        );
        b.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
          loader: "js",
          contents:
            args.path === "server-only"
              ? ""
              : args.path === "../composio"
                ? "export const getComposio=()=>globalThis.__eventsSdk;"
                : "export async function generate(input,schema,signal,meter){await meter?.();return schema.parse(await globalThis.__eventsGenerate(input));}export const rejectSecrets=()=>{};",
        }));
      },
    },
  ],
}).then((result) => {
  const module = { exports: {} };
  new Function("require", "module", "exports", result.outputFiles[0].text)(
    createRequire(path.resolve("tests/job-event-plan.test.ts")),
    module,
    module.exports,
  );
  return module.exports as {
    planJobEvent: typeof import("../src/lib/jobs/event-plan").planJobEvent;
  };
});
const input = jobInput.parse({
  objective:
    "When someone emails me exam grades, reply based on whether the grade is below 80%.",
  employeeId: "30000000-0000-4000-8000-000000000001",
  timing: "event",
  key: "40000000-0000-4000-8000-000000000001",
});
function fixture() {
  const state = globalThis as typeof globalThis & {
    __eventsSdk: unknown;
    __eventsGenerate: (input: Record<string, unknown>) => unknown;
  };
  const email = {
    slug: "MAIL_NEW_MESSAGE",
    name: "New email",
    description: "A new email arrives",
    toolkit: { slug: "mailapp" },
    config: {
      type: "object",
      properties: { query: { type: "string" } },
      additionalProperties: false,
    },
  };
  let pages = 0;
  const sdk = {
    triggers: {
      listTypes: async () =>
        ++pages === 1
          ? {
              items: [
                {
                  ...email,
                  slug: "CHAT_NEW_MESSAGE",
                  name: "New chat message",
                  description: "A team chat message arrives",
                  toolkit: { slug: "chatapp" },
                },
              ],
              nextCursor: "next",
            }
          : {
              items: [email, { ...email, toolkit: { slug: "notconnected" } }],
              nextCursor: null,
            },
      getType: async () => email,
    },
  };
  state.__eventsSdk = sdk;
  state.__eventsGenerate = (data) =>
    data.availableEvents
      ? {
          event: (data.availableEvents as { key: string; name: string }[]).find(
            (t) => t.name === "New email",
          )!.key,
          reason: "Watch new emails.",
        }
      : {
          configurationJson: JSON.stringify({
            query: "from:infusion201@gmail.com",
          }),
          missing: "",
        };
  return { state, sdk, email, pages: () => pages };
}
test("The employee selects a real app event and configuration without a customer-provided slug", async () => {
  const f = fixture();
  const { planJobEvent } = await bundled;
  const plan = await planJobEvent(
    input,
    [
      { accountId: "mail-account", toolkit: "mailapp", name: "Mail" },
      { accountId: "chat-account", toolkit: "chatapp", name: "Chat" },
    ],
    AbortSignal.timeout(1000),
  );
  assert.equal(plan.type.slug, "MAIL_NEW_MESSAGE");
  assert.equal(plan.account.accountId, "mail-account");
  assert.deepEqual(plan.config, { query: "from:infusion201@gmail.com" });
  assert.equal(plan.modelCalls, 2);
  assert.equal(f.pages(), 2);
});
test("Event selection rejects unavailable capabilities, invalid config, and cross-account metadata", async () => {
  const f = fixture();
  const { planJobEvent } = await bundled;
  const accounts = [
    { accountId: "mail-account", toolkit: "mailapp", name: "Mail" },
  ];
  f.state.__eventsGenerate = () => ({
    event: "unavailable",
    reason:
      "Connect an app with an incoming email event, or use a daily schedule.",
  });
  await assert.rejects(
    () => planJobEvent(input, accounts, AbortSignal.timeout(1000)),
    /daily schedule/,
  );
  f.state.__eventsGenerate = (data) =>
    data.availableEvents
      ? {
          event: (data.availableEvents as { key: string }[])[0].key,
          reason: "Email",
        }
      : { configurationJson: '{"invented_parameter":true}', missing: "" };
  await assert.rejects(
    () => planJobEvent(input, accounts, AbortSignal.timeout(1000)),
    /invalid app inputs/,
  );
  await assert.rejects(
    () =>
      planJobEvent(
        { ...input, event: { slug: "MAIL_NEW_MESSAGE", accountId: "foreign" } },
        accounts,
        AbortSignal.timeout(1000),
      ),
    /not authorized/,
  );
  f.sdk.triggers.getType = async () => ({
    ...f.email,
    toolkit: { slug: "different-app" },
  });
  await assert.rejects(
    () =>
      planJobEvent(
        {
          ...input,
          event: { slug: "MAIL_NEW_MESSAGE", accountId: "mail-account" },
        },
        accounts,
        AbortSignal.timeout(1000),
      ),
    /authorized app/,
  );
});
test("Missing trigger configuration asks only for business context before any registration", async () => {
  const f = fixture();
  const { planJobEvent } = await bundled;
  f.state.__eventsGenerate = (data) =>
    data.availableEvents
      ? {
          event: (data.availableEvents as { key: string }[])[0].key,
          reason: "Email",
        }
      : {
          configurationJson: "{}",
          missing: "Which customer mailbox should Alex watch?",
        };
  await assert.rejects(
    () =>
      planJobEvent(
        input,
        [{ accountId: "mail-account", toolkit: "mailapp", name: "Mail" }],
        AbortSignal.timeout(1000),
      ),
    /Which customer mailbox/,
  );
});

test("A valid trigger configuration is not blocked by an unnecessary downstream grade-format question", async () => {
  const f = fixture();
  const { planJobEvent } = await bundled;
  f.state.__eventsGenerate = (data) =>
    data.availableEvents
      ? {
          event: (data.availableEvents as { key: string }[])[0].key,
          reason: "Email",
        }
      : {
          configurationJson: "{}",
          missing:
            "Could you clarify how to extract the grade numerical value from the email body, such as a specific keyword or format?",
        };
  const plan = await planJobEvent(
    input,
    [{ accountId: "mail-account", toolkit: "mailapp", name: "Mail" }],
    AbortSignal.timeout(1000),
  );
  assert.deepEqual(plan.config, {});
});

test("Actual Gmail notification schema uses sender filtering without asking for grade subjects or patterns", async () => {
  const f = fixture();
  const { planJobEvent } = await bundled;
  f.sdk.triggers.getType = async () =>
    ({
      ...f.email,
      slug: "GMAIL_NEW_GMAIL_MESSAGE",
      toolkit: { slug: "gmail" },
      config: {
        type: "object",
        properties: { query: { type: "string" }, userId: { type: "string" } },
        additionalProperties: false,
      },
    }) as any;
  f.state.__eventsGenerate = () => {
    throw new Error("No model is needed to configure a known Gmail sender");
  };
  const plan = await planJobEvent(
    {
      ...input,
      objective:
        "Check emails from infusion201@gmail.com, identify grades and reply above or below 80%.",
      event: { slug: "GMAIL_NEW_GMAIL_MESSAGE", accountId: "gmail-account" },
    },
    [{ accountId: "gmail-account", toolkit: "gmail", name: "Gmail" }],
    AbortSignal.timeout(1000),
  );
  assert.deepEqual(plan.config, {
    userId: "me",
    query: "from:infusion201@gmail.com",
  });
  assert.equal(plan.modelCalls, 0);
});
