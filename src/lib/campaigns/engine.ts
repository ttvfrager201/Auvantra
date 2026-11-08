import type { CampaignStore } from "./store";
import { type Campaign, type DeliveryProvider, type Readiness } from "./model";
export function initialChecks(): Readiness {
  return Object.fromEntries(
    [
      ["recipients", "Source addresses, duplicates and exclusions are saved."],
      [
        "suppression",
        "Confirm your current unsubscribe list, including an empty list.",
      ],
      [
        "history",
        "Confirm previous contacts. Gmail history is also checked before each send.",
      ],
      [
        "commercial",
        "Add your business details and confirm permission to contact these recipients.",
      ],
      ["sender", "Connect and verify your sending account."],
      [
        "capacity",
        "Check recent sent activity and your conservative daily sending allowance.",
      ],
      [
        "capabilities",
        "Verify actual sending and sent-message receipt operations.",
      ],
    ].map(([key, message]) => [key, { status: "not_configured", message }]),
  );
}
export async function tickCampaign(
  store: Pick<CampaignStore, "claim" | "command">,
  _factory: (campaign: Campaign) => DeliveryProvider,
): Promise<boolean> {
  const c = await store.claim();
  if (!c) return false;
  await store.command(
    "pause",
    c.id,
    { id: c.user_id, orgId: c.organization_id },
    {},
    c.lease_token,
  );
  return true;
}
