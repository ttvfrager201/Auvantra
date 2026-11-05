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
  schemaFingerprint: z.string().optional(),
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
  slug = slug.toUpperCase();
  return /^GMAIL_.*(SEND|REPLY)/.test(slug);
}
/** Financial, destructive, employee-data, and outgoing communication writes always need human review. */
export function requiresSensitiveConfirmation(slug: string) {
  slug = slug.toUpperCase();
  return (
    requiresMailConfirmation(slug) ||
    /(^|_)(DELETE|REMOVE|DESTROY|TRANSFER|PAY|PAYMENT|PAYROLL|REFUND|CHARGE|PAYOUT|CAPTURE|DEBIT|CREDIT|CHECKOUT|WITHDRAW|WITHDRAWAL|DISBURSE|AUTHORIZE|AUTHORIZATION|SETTLE|SETTLEMENT|API|HTTP|REQUEST|PROXY|GRAPHQL|SQL|QUERY|EXECUTE|RUN|SUBMIT|BULK|BATCH|BROADCAST|SEND|PUBLISH|GRANT|REVOKE|PERMISSION|PERMISSIONS|SHARE|INVITE)(_|$)/.test(
      slug,
    ) ||
    (/EMPLOYEE|EMPLOYMENT|SALARY|COMPENSATION|BANK_ACCOUNT/.test(slug) &&
      needsToolApproval(slug))
  );
}
export function needsToolApproval(slug: string) {
  slug = slug.toUpperCase();
  // Fail closed for unfamiliar verbs. Toolkit names are not an authorization policy.
  const operation = slug.split("_").slice(1).join("_");
  if (
    /(?:^|_)(?:AND|THEN)_(?:RUN|PAY|CHARGE|CAPTURE|DEBIT|CREDIT|PAYOUT|AUTHORIZE|WITHDRAW|SETTLE)(?:_|$)/.test(
      operation,
    )
  )
    return true;
  if (
    /(^|_)(API|HTTP|REQUEST|PROXY|GRAPHQL|SQL|DELETE|REMOVE|SEND|SUBMIT|PAY|EXECUTE|CREATE|UPDATE|WRITE|UPSERT|POST|PUT|PATCH|PUBLISH|TRANSFER|REFUND|CANCEL|ARCHIVE|MUTATE|QUERY)(_|$)/.test(
      operation,
    )
  )
    return true;
  const readVerb =
    "GET|LIST|FETCH|SEARCH|READ|FIND|RETRIEVE|DESCRIBE|CHECK|LOOKUP|COUNT";
  // RUN can name a resource after a read verb, but RUN_GET is an execution
  // capability rather than a safe suffix-style lookup.
  if (
    /(^|_)(RUN|CHARGE|CAPTURE|DEBIT|CREDIT|PAYOUT|AUTHORIZE|WITHDRAW|SETTLE)(_|$)/.test(
      operation,
    ) &&
    !new RegExp(`^(${readVerb})(_|$)`).test(operation)
  )
    return true;
  // Providers use both GET_RESOURCE and RESOURCE_GET. Reject mutation/escape verbs above first.
  return !(
    new RegExp(`^(${readVerb}|BATCH_GET)(_|$)`).test(operation) ||
    new RegExp(`_(${readVerb})$`).test(operation)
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
