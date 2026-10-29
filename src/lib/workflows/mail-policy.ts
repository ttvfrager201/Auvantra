import type { Action } from "./schema";
export function mailRecord(action: Action): string | undefined {
  if (!/^GMAIL_.*(SEND|REPLY)/.test(action.tool)) return;
  const id =
    action.args.message_id ??
    action.args.messageId ??
    action.args.thread_id ??
    action.args.threadId ??
    action.args.in_reply_to;
  return typeof id === "string" && id.length > 0 && id.length <= 500
    ? id
    : undefined;
}
// Automatic replies require an observed inbox message with its real sender and headers.
// Missing or ambiguous metadata falls back to exact-action human approval.
export function observedRoutineReply(
  action: Action,
  observations: unknown,
): boolean {
  const id = mailRecord(action);
  if (!id) return false;
  let eligible = false;
  function visit(value: unknown, depth = 0) {
    if (depth > 16 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach((v) => visit(v, depth + 1));
      return;
    }
    const v = value as Record<string, unknown>;
    const matches = [
      v.id,
      v.messageId,
      v.message_id,
      v.threadId,
      v.thread_id,
    ].includes(id);
    if (matches) {
      const payload = v.payload as Record<string, unknown> | undefined;
      const raw = payload?.headers ?? v.headers;
      const headers: Record<string, string> = {};
      if (Array.isArray(raw))
        for (const h of raw) {
          if (h && typeof h.name === "string" && typeof h.value === "string")
            headers[h.name.toLowerCase()] = h.value;
        }
      const labels = v.labelIds ?? v.label_ids;
      const sender = headers.from
        ?.match(/[^\s<>"(),;]+@[^\s<>"(),;]+/)?.[0]
        .toLowerCase();
      const to =
        action.args.to ?? action.args.recipient_email ?? action.args.recipient;
      const recipientsMatch =
        typeof to === "string" &&
        to.trim().toLowerCase() === sender &&
        (!action.args.cc ||
          (Array.isArray(action.args.cc) && action.args.cc.length === 0)) &&
        (!action.args.bcc ||
          (Array.isArray(action.args.bcc) && action.args.bcc.length === 0)) &&
        (!action.args.extra_recipients ||
          (Array.isArray(action.args.extra_recipients) &&
            action.args.extra_recipients.length === 0));
      const automated =
        (headers["auto-submitted"] &&
          headers["auto-submitted"].toLowerCase() !== "no") ||
        /bulk|list|junk/i.test(headers.precedence || "") ||
        headers["list-id"] ||
        /no-?reply|mailer-daemon/i.test(sender || "");
      if (
        sender &&
        headers.to &&
        Array.isArray(labels) &&
        labels.includes("INBOX") &&
        !labels.includes("SENT") &&
        !labels.includes("DRAFT") &&
        recipientsMatch &&
        !automated
      )
        eligible = true;
    }
    Object.values(v).forEach((x) => visit(x, depth + 1));
  }
  visit(observations);
  return eligible;
}
