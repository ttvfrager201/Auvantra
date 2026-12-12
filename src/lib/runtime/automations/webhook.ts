import { Composio } from "@composio/core";
import type { VerifiedEvent } from "./runs";
// verifyWebhook parses locally with the installed provider SDK. No tool is executed here.
export async function verifyDelivery(
  raw: string,
  headers: Headers,
  secret: string,
  verify: Composio["triggers"]["verifyWebhook"],
  now = Date.now(),
) {
  const id = headers.get("webhook-id"),
    timestamp = headers.get("webhook-timestamp"),
    signature = headers.get("webhook-signature");
  if (
    !id ||
    !timestamp ||
    !signature ||
    !Number.isSafeInteger(Number(timestamp)) ||
    Math.abs(now / 1000 - Number(timestamp)) > 300
  )
    throw new Error("Invalid delivery");
  const verified = await verify({
    payload: raw,
    id,
    timestamp,
    signature,
    secret,
    tolerance: 300,
  });
  const p = verified.payload;
  if (!p.id || !p.metadata?.connectedAccount?.id || !p.userId || !p.triggerSlug)
    throw new Error("Incomplete signed event binding");
  const eventKey =
    verified.version === "V3" &&
    "id" in verified.rawPayload &&
    typeof verified.rawPayload.id === "string"
      ? "event:" + verified.rawPayload.id
      : "delivery:" + id;
  return {
    instance: p.id,
    account: p.metadata.connectedAccount.id,
    providerUser: p.userId,
    type: p.triggerSlug,
    key: eventKey,
    payload: p.payload,
  } satisfies VerifiedEvent;
}
