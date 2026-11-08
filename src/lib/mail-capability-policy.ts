/** Product policy: campaign delivery is unavailable, regardless of provider readiness. */
export const bulkCampaignSendingEnabled = false;
export { campaignExplanation as bulkCampaignBlockedMessage } from "./intent-policy";
export function bulkMailObjective(objective: string) {
  return (
    /(?:cold\s+(?:email|outreach)|(?:bulk|mass)\s+(?:email|mail|outreach)|(?:email|outreach|mail)\s+campaign|campaign\s+(?:email|send|delivery)|send\b[^\n]{0,50}\b(?:hundreds|thousands)\b)/i.test(
      objective,
    ) ||
    [
      ...objective.matchAll(
        /\b([\d,]+)\s+(?:personalized\s+)?(?:cold\s+)?(?:emails?|messages?|recipients?|leads?)\b/gi,
      ),
    ].some((match) => Number(match[1].replaceAll(",", "")) >= 100)
  );
}
/** Count actual outgoing envelope recipients as well as the original request. */
export function bulkMailSend(objective: string, args: Record<string, unknown>) {
  const addresses = [
    args.to,
    args.recipient,
    args.recipient_email,
    args.cc,
    args.bcc,
    args.extra_recipients,
  ]
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .flatMap((value) =>
      typeof value === "string"
        ? value.split(/[,;\n]/).filter((part) => part.trim())
        : [],
    );
  return bulkMailObjective(objective) || addresses.length >= 100;
}
