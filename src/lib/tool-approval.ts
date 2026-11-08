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
export {
  requiresMailConfirmation,
  requiresSensitiveConfirmation,
  needsToolApproval,
} from "./tool-risk";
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
