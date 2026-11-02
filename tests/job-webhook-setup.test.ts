import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configureJobWebhook,
  webhookService,
} from "../src/lib/jobs/webhook-setup";
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "agentos-webhook-"));
  const envFile = join(dir, ".env.local");
  writeFileSync(envFile, "KEEP=value\n");
  const calls: unknown[] = [];
  const subscriptions = {
    list: async () => ({
      items: [] as { webhookUrl: string; enabledEvents: string[] }[],
    }),
    set: async (options: unknown) => {
      calls.push(options);
      return { id: "subscription", secret: "test-signing-secret" };
    },
  };
  const sdk = { webhooks: { subscriptions } } as unknown as Parameters<
    typeof configureJobWebhook
  >[0]["sdk"];
  return { dir, envFile, calls, sdk, subscriptions };
}
test("Server webhook setup verifies public reachability and saves the secret privately", async () => {
  const f = fixture();
  try {
    const result = await configureJobWebhook({
      origin: "https://agentos.example",
      envFile: f.envFile,
      sdk: f.sdk,
      fetcher: async () =>
        Response.json({ service: webhookService, configured: false }),
    });
    assert.equal(result.url, "https://agentos.example/api/webhooks/composio");
    assert.equal(statSync(f.envFile).mode & 0o777, 0o600);
    assert.match(readFileSync(f.envFile, "utf8"), /KEEP=value/);
    assert.match(
      readFileSync(f.envFile, "utf8"),
      /COMPOSIO_WEBHOOK_SECRET="test-signing-secret"/,
    );
    assert.equal("secret" in result, false);
    assert.deepEqual(f.calls, [
      {
        webhookUrl: result.url,
        enabledEvents: ["composio.trigger.message"],
        version: "V3",
      },
    ]);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
test("Private URLs and another consumer subscription cannot be silently published or replaced", async () => {
  const f = fixture();
  try {
    await assert.rejects(
      () =>
        configureJobWebhook({
          origin: "https://private.example",
          envFile: f.envFile,
          sdk: f.sdk,
          fetcher: async () => new Response("", { status: 401 }),
        }),
      /public.*production domain/,
    );
    assert.equal(f.calls.length, 0);
    assert.doesNotMatch(
      readFileSync(f.envFile, "utf8"),
      /COMPOSIO_WEBHOOK_SECRET/,
    );
    f.subscriptions.list = async () => ({
      items: [
        {
          webhookUrl: "https://another-consumer.example/hook",
          enabledEvents: ["composio.trigger.message"],
        },
      ],
    });
    await assert.rejects(
      () =>
        configureJobWebhook({
          origin: "https://agentos.example",
          envFile: f.envFile,
          sdk: f.sdk,
          fetcher: async () => Response.json({ service: webhookService }),
        }),
      /another consumer/,
    );
    assert.equal(f.calls.length, 0);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
