import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
const proposalSchema = z.object({
  accountId: z.string(),
  org: z.string(),
  user: z.string(),
  conversationId: z.uuid(),
  requestId: z.uuid(),
  tool: z.string(),
  version: z.string(),
  args: z.record(z.string(), z.unknown()),
  expires: z.number(),
});
function secret() {
  const key = process.env.COMPOSIO_API_KEY;
  if (!key) throw new Error("Integration service unavailable.");
  return key;
}
/** Gmail outgoing mail always needs explicit confirmation, even with account-wide allow. */
export function requiresMailConfirmation(slug: string) {
  return /^GMAIL_.*(SEND|REPLY)/.test(slug);
}
/** Financial, destructive, employee-data, and outgoing communication writes always need human review. */
export function requiresSensitiveConfirmation(slug: string) {
  return requiresMailConfirmation(slug) ||
    /(^|_)(DELETE|REMOVE|DESTROY|TRANSFER|PAY|PAYMENT|PAYROLL|REFUND|SUBMIT|BULK|BROADCAST|SEND|PUBLISH)(_|$)/.test(slug) ||
    (/EMPLOYEE|EMPLOYMENT|SALARY|COMPENSATION|BANK_ACCOUNT/.test(slug) && needsToolApproval(slug));
}
export function needsToolApproval(slug: string) {
  // Fail closed for unfamiliar verbs. Toolkit names are not an authorization policy.
  const operation = slug.split("_").slice(1).join("_");
  if (
    /(^|_)(API|HTTP|REQUEST|PROXY|GRAPHQL|SQL|DELETE|REMOVE|SEND|SUBMIT|PAY|PAYMENT|EXECUTE|RUN|CREATE|UPDATE|UPSERT|POST|PUT|PATCH|PUBLISH|TRANSFER|REFUND|CANCEL|ARCHIVE|MUTATE|QUERY)(_|$)/.test(
      operation,
    )
  )
    return true;
  return !/^(GET|LIST|FETCH|SEARCH|READ|FIND|RETRIEVE|DESCRIBE|CHECK|LOOKUP|QUERY|COUNT|BATCH_GET)(_|$)/.test(
    operation,
  );
}
export function signToolApproval(proposal: z.infer<typeof proposalSchema>) {
  const payload = Buffer.from(
    JSON.stringify(proposalSchema.parse(proposal)),
  ).toString("base64url");
  return (
    payload +
    "." +
    createHmac("sha256", secret()).update(payload).digest("base64url")
  );
}
export function verifyToolApproval(token: string, org: string, user: string) {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) throw new Error("Invalid approval.");
  const expected = createHmac("sha256", secret()).update(payload).digest();
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    throw new Error("Invalid approval.");
  const proposal = proposalSchema.parse(
    JSON.parse(Buffer.from(payload, "base64url").toString()),
  );
  if (
    proposal.org !== org ||
    proposal.user !== user ||
    proposal.expires < Date.now()
  )
    throw new Error("Approval expired or belongs to another workspace.");
  return proposal;
}
