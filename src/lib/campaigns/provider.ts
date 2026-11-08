import {
  bulkCampaignSendingEnabled,
  bulkCampaignBlockedMessage,
} from "../mail-capability-policy";
import "server-only";
import {
  discoverAuthorizedTools,
  workflowServices,
  workerDatabase,
} from "../workflows/services";
import { getComposio, composioUserId } from "../composio";
import {
  validateToolArguments,
  confirmedToolResult,
} from "../workflows/tool-contract";
import { permissionMode } from "../integration-permissions";
import { db } from "../db";
import { meterWorkspace } from "../billing";
import {
  Campaign,
  DeliveryProvider,
  Transport,
  Recipient,
  ProviderFault,
  fingerprint,
  gmailGrantedPermissions,
} from "./model";
import type { Viewer } from "../types";
import { randomUUID } from "node:crypto";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
// These are argument aliases, never invented parameters: only keys declared by the selected schema are emitted.
export function gmailArgs(schema: Obj, values: Record<string, unknown>) {
  const properties = obj(schema.properties),
    args: Obj = {};
  const aliases: Record<string, string[]> = {
    user: ["user_id", "userId"],
    query: ["q", "query"],
    limit: ["max_results", "maxResults"],
    cursor: ["page_token", "pageToken"],
    id: ["message_id", "messageId", "id"],
    recipient: ["recipient_email", "to"],
    subject: ["subject"],
    body: ["body"],
  };
  for (const [role, value] of Object.entries(values)) {
    const field = (aliases[role] || [role]).find((k) => k in properties);
    if (!field) {
      if (role === "user" || (role === "cursor" && value == null)) continue;
      throw new Error(
        `The selected Gmail operation cannot provide ${role}. Reconnect or use another supported operation.`,
      );
    }
    if (value != null)
      args[field] =
        properties[field] &&
        obj(properties[field]).type === "array" &&
        !Array.isArray(value)
          ? [value]
          : value;
  }
  // Disable provider-generated signatures and formatting so the approved text stays exact.
  if ("is_html" in properties) args.is_html = false;
  if ("include_signature" in properties) args.include_signature = false;
  if ("format" in properties) args.format = "full";
  validateToolArguments(schema, args);
  return args;
}
export class GmailDeliveryProvider implements DeliveryProvider {
  constructor(
    private user: Viewer,
    private meter = true,
  ) {}
  private async access(c: Campaign, signal: AbortSignal) {
    if (!c.setup || c.setup.toolkit !== "gmail")
      throw new Error(
        "This sending provider has no verified delivery adapter yet. Choose Gmail for a small, paced campaign.",
      );
    const services = workflowServices(workerDatabase());
    await services.identity({
      org_id: c.organization_id,
      user_id: c.user_id,
    } as Parameters<typeof services.identity>[0]);
    await services.employee(this.user, c.employee_id, 1);
    if (
      ["read", "block"].includes(
        permissionMode(db(), this.user, c.setup.accountId, c.employee_id),
      )
    )
      throw new Error(
        "Allow this employee to send using the selected account, then check again.",
      );
    return discoverAuthorizedTools(
      this.user,
      "gmail",
      c.employee_id,
      "Discover profile, sent-message search, message content and exact plain-text sending",
      signal,
      c.setup.accountId,
    );
  }
  async discover(c: Campaign, signal: AbortSignal): Promise<Transport> {
    const access = await this.access(c, signal),
      tools: Transport["tools"] = {};
    const permissionsFingerprint = gmailGrantedPermissions(
      access.account.state,
    );
    const roles = {
      profile: ["GMAIL_GET_PROFILE"],
      history: ["GMAIL_FETCH_EMAILS", "GMAIL_LIST_MESSAGES"],
      get: ["GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", "GMAIL_GET_MESSAGE"],
      send: ["GMAIL_SEND_EMAIL"],
    };
    for (const [role, slugs] of Object.entries(roles)) {
      const candidate = slugs
        .map((s) => access.tools.find((t) => t.slug === s))
        .find(Boolean);
      if (!candidate)
        throw new Error(
          `This connection is missing a required ${role} capability. Reconnect Gmail with the requested permissions.`,
        );
      const raw = await getComposio().tools.getRawComposioToolBySlug(
        candidate.slug,
        undefined,
        { signal },
      );
      if (!raw.version || raw.version.toLowerCase() === "latest")
        throw new Error(
          "This Gmail capability does not provide a stable tool version.",
        );
      const schema = obj(raw.inputParameters);
      tools[role] = {
        slug: raw.slug,
        version: raw.version,
        schema,
        fingerprint: fingerprint(schema),
      };
    }
    return {
      toolkit: "gmail",
      permissionsFingerprint,
      accountId: c.setup!.accountId,
      sender: c.setup!.senderEmail,
      senderKey: fingerprint(["gmail", c.setup!.senderEmail]),
      tools,
    };
  }
  async authorize(c: Campaign, signal: AbortSignal) {
    const fresh = await this.discover(c, signal);
    if (fingerprint(fresh) !== fingerprint(c.transport))
      throw new Error(
        "Gmail permissions or capabilities changed. Check and approve the updated batch again.",
      );
  }
  private async execute(
    c: Campaign,
    role: string,
    values: Obj,
    signal: AbortSignal,
  ) {
    const tool = c.transport?.tools[role];
    if (!tool) throw new Error("The sending capability has not been verified.");
    const args = gmailArgs(tool.schema, values);
    if (this.meter) {
      try {
        await meterWorkspace(
          workerDatabase(),
          this.user,
          "tool_calls",
          `campaign:${c.id}:${role}:${randomUUID()}`,
        );
      } catch (error) {
        if (role === "send")
          throw new ProviderFault(
            "Your workspace usage allowance could not authorize this send. Check usage and try again.",
            "auth",
            "rejected",
          );
        throw error;
      }
    }
    let result;
    try {
      result = await getComposio()
        .getClient()
        .withOptions({ maxRetries: 0 })
        .tools.execute(
          tool.slug,
          {
            user_id: composioUserId(this.user),
            connected_account_id: c.transport!.accountId,
            version: tool.version,
            arguments: args,
          },
          { signal },
        );
    } catch (error) {
      // A transport rejection is not evidence that the provider did not accept a write.
      throw new ProviderFault(
        role === "send"
          ? "Sending outcome could not be confirmed."
          : "Gmail could not be read. Reconnect or try checking again.",
        "unknown",
        "unknown",
      );
    }
    if (!confirmedToolResult(result)) {
      const data = obj(result),
        detail = JSON.stringify(data.error || data.data || {}).slice(0, 1000);
      // Only explicit Gmail rejection reasons qualify for a safe retry. Generic proxy 429/5xx do not.
      const kind =
        /dailyLimitExceeded|mailSendingLimitExceeded|sending limit/i.test(
          detail,
        )
          ? "quota"
          : /userRateLimitExceeded|rateLimitExceeded/.test(detail)
            ? "rate"
            : /invalid_grant|authError|insufficientPermissions/.test(detail)
              ? "auth"
              : /invalidArgument|invalid recipient/i.test(detail)
                ? "invalid"
                : "unknown";
      throw new ProviderFault(
        kind === "quota"
          ? "Gmail has reached a sending limit."
          : kind === "auth"
            ? "Reconnect Gmail with sending permissions."
            : "Gmail rejected or could not confirm this operation.",
        kind,
        kind === "unknown" ? "unknown" : "rejected",
        kind === "quota" ? 86400 : 60,
      );
    }
    return obj(result.data);
  }
  async inspect(c: Campaign, signal: AbortSignal) {
    const state = obj(c.observation.state),
      since = Number(state.since || Math.floor(Date.now() / 1000) - 86400);
    if (!state.profile) {
      const profile = await this.execute(c, "profile", { user: "me" }, signal),
        sender = String(
          profile.emailAddress || profile.email_address || "",
        ).toLowerCase();
      if (sender !== c.setup!.senderEmail)
        throw new Error(
          "The connected Gmail address does not match your selected sender. Correct the sender address.",
        );
      state.profile = true;
      state.since = since;
      state.count = 0;
      state.seen = [];
      state.sender = sender;
    }
    const result = await this.execute(
      c,
      "history",
      {
        user: "me",
        query: `in:sent after:${since}`,
        limit: 100,
        ...(state.cursor ? { cursor: state.cursor } : {}),
      },
      signal,
    );
    const messages = result.messages ?? result.emails;
    if (!Array.isArray(messages))
      throw new Error(
        "Gmail did not return a verifiable sent-message collection. Sending remains paused.",
      );
    const seen = new Set(
      Array.isArray(state.seen) ? state.seen.map(String) : [],
    );
    for (const message of messages) {
      const m = obj(message),
        id = String(m.id || m.messageId || "");
      if (!id || seen.has(id))
        throw new Error(
          "Gmail returned an incomplete or repeated history page.",
        );
      seen.add(id);
      // Conservatively reserve up to 100 recipients for metadata-only messages; never use resultSizeEstimate as quota.
      const headers = Array.isArray(obj(m.payload).headers)
        ? (obj(m.payload).headers as Obj[])
        : [];
      const destinations = headers
        .filter((h) => /^(to|cc|bcc)$/i.test(String(h.name)))
        .map((h) => String(h.value))
        .join(",");
      const addresses = destinations.match(
        /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
      );
      state.count =
        Number(state.count) + (addresses?.length ? addresses.length : 100);
    }
    const cursor = result.nextPageToken || result.next_page_token;
    if (cursor && cursor === state.cursor)
      throw new Error(
        "Gmail repeated its history cursor. Sending remains paused.",
      );
    state.cursor = cursor || null;
    state.seen = [...seen].slice(-1000);
    const observed = Number(state.count),
      complete = !cursor || observed >= c.setup!.dailyCap;
    return {
      sender: String(state.sender),
      observed,
      complete,
      state,
      checkedAt: new Date().toISOString(),
    };
  }
  async prepare(c: Campaign, sample: Recipient) {
    gmailArgs(c.transport!.tools.send.schema, {
      user: "me",
      recipient: sample.recipient,
      subject: sample.subject,
      body: sample.body,
    });
    gmailArgs(c.transport!.tools.get.schema, {
      user: "me",
      id: "readiness-schema-validation-only",
    });
    return c.transport!;
  }
  async previouslyContacted(
    c: Campaign,
    recipient: Recipient,
    signal: AbortSignal,
  ) {
    const data = await this.execute(
      c,
      "history",
      { user: "me", query: `in:sent to:${recipient.recipient}`, limit: 1 },
      signal,
    );
    const messages = data.messages ?? data.emails;
    if (!Array.isArray(messages))
      throw new Error("Previous contact history could not be verified.");
    return messages.length > 0;
  }
  async send(c: Campaign, r: Recipient, signal: AbortSignal) {
    if (!bulkCampaignSendingEnabled)
      throw new Error(bulkCampaignBlockedMessage);
    const data = await this.execute(
      c,
      "send",
      { user: "me", recipient: r.recipient, subject: r.subject, body: r.body },
      signal,
    );
    const messageId = String(
      data.id || data.messageId || data.message_id || "",
    );
    if (!messageId)
      throw new ProviderFault(
        "Gmail returned no message identity. This message will not be resent.",
        "unknown",
        "unknown",
      );
    return { messageId, provider: "gmail" };
  }
  async verify(c: Campaign, r: Recipient, signal: AbortSignal) {
    await this.authorize(c, signal);
    const data = await this.execute(
      c,
      "get",
      { user: "me", id: r.message_id },
      signal,
    );
    const payload = obj(data.payload),
      headers = Array.isArray(payload.headers)
        ? (payload.headers as Obj[])
        : [];
    const header = (name: string) =>
      String(
        headers.find((h) => String(h.name).toLowerCase() === name)?.value || "",
      );
    const plainParts = (part: Obj, depth = 0): string[] => {
      if (depth > 8) return [];
      const data = obj(part.body).data;
      if (part.mimeType === "text/plain" && typeof data === "string")
        return [Buffer.from(data, "base64url").toString("utf8")];
      return Array.isArray(part.parts)
        ? part.parts.flatMap((p) => plainParts(obj(p), depth + 1))
        : [];
    };
    const normalizeBody = (s: string) =>
      s.replace(/\r\n/g, "\n").replace(/\n$/, "");
    const bodyVerified = plainParts(payload).some(
      (text) => normalizeBody(text) === normalizeBody(r.body),
    );
    const labels = data.labelIds || data.label_ids;
    const addresses = (value: string) =>
      Array.from(
        value.toLowerCase().matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g),
        (m) => m[0],
      );
    const destinations = addresses(header("to"));
    const verified =
      String(data.id || data.messageId) === r.message_id &&
      Array.isArray(labels) &&
      labels.includes("SENT") &&
      header("subject") === r.subject &&
      bodyVerified &&
      destinations.length === 1 &&
      destinations[0] === r.recipient &&
      addresses(header("from")).length === 1 &&
      addresses(header("from"))[0] === c.transport!.sender &&
      !header("cc") &&
      !header("bcc");
    return {
      verified,
      receipt: {
        provider: "gmail",
        messageId: r.message_id,
        sentLabel: verified,
        bodyVerified,
        recipient: r.recipient,
        subject: r.subject,
        checkedAt: new Date().toISOString(),
      },
    };
  }
}
// New adapters must satisfy the same inspect/send/verify contract; catalogue presence alone never enables bulk delivery.
export const campaignProvider = (c: Campaign): DeliveryProvider =>
  new GmailDeliveryProvider({
    id: c.user_id,
    orgId: c.organization_id,
    role: "owner",
    name: "Campaign owner",
    email: "",
  });
