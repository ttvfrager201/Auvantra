import type { Composio } from "@composio/core";
import { readFileSync, writeFileSync, chmodSync } from "node:fs";
export const webhookService = "agentos-composio-webhook";
/** Operator setup only. Never replaces another project's delivery destination implicitly. */
export async function configureJobWebhook({
  origin,
  envFile,
  sdk,
  fetcher = fetch,
}: {
  origin: string;
  envFile: string;
  sdk: Pick<Composio, "webhooks">;
  fetcher?: typeof fetch;
}) {
  const base = new URL(origin);
  if (
    base.protocol !== "https:" ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw new Error("Use the public HTTPS origin of this AgentOS deployment.");
  let url = new URL("/api/webhooks/composio", base.origin).toString();
  const response = await fetcher(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(15000),
  });
  const status = response.ok ? await response.json().catch(() => null) : null;
  if (!response.ok || status?.service !== webhookService)
    throw new Error(
      `Composio cannot reach the AgentOS webhook at ${url} (HTTP ${response.status}). For Codespaces, make port 3000 public in the Ports panel, or use a public production domain. Keep the app's sign-in enabled.`,
    );
  const existing = await sdk.webhooks.subscriptions.list(
    { limit: 100 },
    { signal: AbortSignal.timeout(15000) },
  );
  const legacyUrl = new URL("/api/workflows/webhook", base.origin).toString();
  if (
    existing.items.some(
      (item) => item.webhookUrl !== url && item.webhookUrl !== legacyUrl,
    )
  )
    throw new Error(
      "This Composio project already delivers to a different URL. Use a separate project or explicitly move that subscription in Composio; this command will not replace another consumer.",
    );
  if (existing.items.length === 1 && existing.items[0].webhookUrl === legacyUrl)
    url = legacyUrl;
  const events = [
    ...new Set([
      ...existing.items.flatMap((item) => item.enabledEvents),
      "composio.trigger.message",
    ]),
  ];
  const subscription = await sdk.webhooks.subscriptions.set(
    { webhookUrl: url, enabledEvents: events, version: "V3" },
    { signal: AbortSignal.timeout(20000) },
  );
  if (!subscription.secret)
    throw new Error(
      "Composio did not return a signing secret. Configure the signing secret on this server before enabling events.",
    );
  let contents = "";
  try {
    contents = readFileSync(envFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const line = `COMPOSIO_WEBHOOK_SECRET=${JSON.stringify(subscription.secret)}`;
  const updated = /^COMPOSIO_WEBHOOK_SECRET=.*$/m.test(contents)
    ? contents.replace(/^COMPOSIO_WEBHOOK_SECRET=.*$/m, line)
    : contents.trimEnd() + "\n" + line + "\n";
  writeFileSync(envFile, updated, { mode: 0o600 });
  chmodSync(envFile, 0o600);
  return { id: subscription.id, url, configured: true };
}
