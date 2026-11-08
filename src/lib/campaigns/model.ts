import { z } from "zod";
import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { stableToolKey } from "../chat-tool-cache";
import type { LeadRecord } from "../lead-preview";
export const setupSchema = z
  .object({
    accountId: z.string().min(1).max(150),
    toolkit: z.enum(["gmail", "resend"]),
    senderEmail: z
      .email()
      .max(254)
      .transform((s) => s.toLowerCase()),
    businessName: z.string().trim().min(2).max(150),
    postalAddress: z.string().trim().min(10).max(500),
    permissionConfirmed: z.literal(true),
    unsubscribeListConfirmed: z.literal(true),
    contactedEmails: z.array(z.email().max(254)).max(20000).default([]),
    contactedListConfirmed: z.literal(true),
    suppressionEmails: z.array(z.email().max(254)).max(20000).default([]),
    dailyCap: z.number().int().min(1).max(100).default(50),
    spacingSeconds: z.number().int().min(60).max(3600).default(120),
  })
  .strict();
export type CampaignSetup = z.infer<typeof setupSchema>;
export type CheckStatus =
  "not_configured" | "checking" | "verified" | "failed" | "requires_attention";
export type Check = {
  status: CheckStatus;
  message: string;
  checkedAt?: string;
};
export type Readiness = Record<string, Check>;
export type Recipient = {
  row: number;
  recipient: string;
  business: string;
  subject: string;
  body: string;
  status: string;
  reason?: string | null;
  message_id?: string | null;
  attempts?: number;
  receipt?: unknown;
};
export type Transport = {
  toolkit: string;
  accountId: string;
  sender: string;
  senderKey: string;
  permissionsFingerprint?: string;
  tools: Record<
    string,
    {
      slug: string;
      version: string;
      schema: Record<string, unknown>;
      fingerprint: string;
    }
  >;
  template?: unknown;
};
export type Campaign = {
  id: string;
  organization_id: string;
  user_id: string;
  employee_id: string;
  source_hash: string;
  setup: CampaignSetup | null;
  status: string;
  checks: Readiness;
  transport: Transport | null;
  observation: Record<string, unknown>;
  manifest_hash: string | null;
  approved_hash: string | null;
  lease_token: string | null;
  revision: number;
  available_at: string;
  error: string | null;
  recipients?: Recipient[];
  counts?: Record<string, number>;
};
export const fingerprint = (value: unknown) =>
  createHash("sha256").update(stableToolKey(value)).digest("hex");
export const normalizeEmail = (s: string) => s.trim().toLowerCase();
export function tokenKey(secret: string) {
  return createHash("sha256").update(secret).digest();
}
export function unsubscribeToken(
  org: string,
  recipient: string,
  secret: string,
) {
  if (secret.length < 32)
    throw new Error(
      "The workspace owner must enable unsubscribe links before sending.",
    );
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", tokenKey(secret), iv);
  const body = Buffer.concat([
    cipher.update(
      JSON.stringify({ org, recipient: normalizeEmail(recipient) }),
      "utf8",
    ),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}
export function decodeUnsubscribe(token: string, secrets: string[]) {
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length < 30 || bytes.length > 1000)
    throw new Error("Invalid unsubscribe link.");
  for (const secret of secrets.filter((s) => s.length >= 32).slice(0, 4))
    try {
      const cipher = createDecipheriv(
        "aes-256-gcm",
        tokenKey(secret),
        bytes.subarray(0, 12),
      );
      cipher.setAuthTag(bytes.subarray(12, 28));
      return z
        .object({ org: z.uuid(), recipient: z.email() })
        .parse(
          JSON.parse(
            Buffer.concat([
              cipher.update(bytes.subarray(28)),
              cipher.final(),
            ]).toString(),
          ),
        );
    } catch {
      /* Permit explicit key rotation without invalidating old opt-outs. */
    }
  throw new Error("Invalid unsubscribe link.");
}
export function publicUnsubscribeBase() {
  const url = new URL(process.env.APP_URL || "");
  if (
    url.protocol !== "https:" ||
    /^(localhost|127\.|\[::1\])/.test(url.hostname)
  )
    throw new Error(
      "A public HTTPS address is required for unsubscribe links.",
    );
  return url.origin;
}
export function buildRecipients(
  records: LeadRecord[],
  setup: CampaignSetup,
  org: string,
  base: string,
  secret: string,
): Recipient[] {
  if (records.length > 10000)
    throw new Error("Campaigns are limited to 10,000 source records.");
  const suppressions = new Set(setup.suppressionEmails.map(normalizeEmail));
  const seen = new Set<string>();
  return records.map((source) => {
    const record = { ...source, recipient: normalizeEmail(source.recipient) };
    const invalid =
      !z.email().safeParse(record.recipient).success ||
      !record.subject.trim() ||
      /[\r\n]/.test(record.subject) ||
      !record.body.trim();
    const reason =
      (invalid ? "invalid_message" : null) ||
      (seen.has(record.recipient) ? "duplicate_recipient" : null) ||
      record.issues[0] ||
      (suppressions.has(record.recipient)
        ? "suppressed"
        : record.recipient === setup.senderEmail
          ? "sender_is_recipient"
          : null);
    seen.add(record.recipient);
    const url = `${base}/unsubscribe/${unsubscribeToken(org, record.recipient || "invalid@example.invalid", secret)}`;
    const footer = `Business outreach from ${setup.businessName}\n${setup.postalAddress}\nTo stop receiving these emails, unsubscribe: ${url}`;
    return {
      row: record.row,
      recipient: record.recipient,
      business: record.business,
      subject: record.subject,
      body: `${record.body}\n\n---\n${footer}`,
      status: reason ? "excluded" : "pending",
      reason,
    };
  });
}
export type Delivery = { messageId: string; logId?: string; provider: string };
export class ProviderFault extends Error {
  constructor(
    message: string,
    public kind: "rate" | "quota" | "auth" | "invalid" | "unknown",
    public outcome: "rejected" | "unknown",
    public retryAfterSeconds = 60,
  ) {
    super(message);
  }
}
export interface DeliveryProvider {
  previouslyContacted(
    campaign: Campaign,
    recipient: Recipient,
    signal: AbortSignal,
  ): Promise<boolean>;
  discover(campaign: Campaign, signal: AbortSignal): Promise<Transport>;
  inspect(
    campaign: Campaign,
    signal: AbortSignal,
  ): Promise<{
    sender: string;
    observed: number;
    complete: boolean;
    state: Record<string, unknown>;
    checkedAt: string;
  }>;
  prepare(
    campaign: Campaign,
    sample: Recipient,
    signal: AbortSignal,
  ): Promise<Transport>;
  authorize(campaign: Campaign, signal: AbortSignal): Promise<void>;
  send(
    campaign: Campaign,
    recipient: Recipient,
    signal: AbortSignal,
  ): Promise<Delivery>;
  verify(
    campaign: Campaign,
    recipient: Recipient,
    signal: AbortSignal,
  ): Promise<{ verified: boolean; receipt: unknown }>;
}

/** Inspect granted OAuth scopes, never credential values or requested auth-config defaults. */
export function gmailGrantedPermissions(state: unknown) {
  const container =
    state && typeof state === "object"
      ? (state as Record<string, unknown>)
      : {};
  const val =
    container.val && typeof container.val === "object"
      ? (container.val as Record<string, unknown>)
      : {};
  const raw = val.scope;
  const scopes = (
    typeof raw === "string"
      ? raw.split(/[\s,]+/)
      : Array.isArray(raw)
        ? raw.filter((s): s is string => typeof s === "string")
        : []
  )
    .filter(Boolean)
    .sort();
  const full = scopes.includes("https://mail.google.com/"),
    modify = scopes.includes("https://www.googleapis.com/auth/gmail.modify");
  const send =
    full ||
    modify ||
    scopes.includes("https://www.googleapis.com/auth/gmail.send") ||
    scopes.includes("https://www.googleapis.com/auth/gmail.compose");
  const read =
    full ||
    modify ||
    scopes.includes("https://www.googleapis.com/auth/gmail.readonly");
  if (!send || !read)
    throw new Error(
      "Gmail has not provided verified permission to read message content and send mail. Reconnect Gmail with both permissions before sending.",
    );
  return fingerprint(scopes);
}
