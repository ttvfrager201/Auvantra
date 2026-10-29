import sanitizeHtml from "sanitize-html";

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
/** Called by the server normalizer only. HTML is reduced to inert text, never mounted. */
export function extractEmail(o: Record<string, unknown>) {
  const payload = obj(o.payload);
  if (!(
    o.subject !== undefined ||
    o.messageText !== undefined ||
    o.snippet !== undefined ||
    Array.isArray(payload.headers)
  ))
    return;
  const headers: Record<string, string> = {};
  for (const entry of (Array.isArray(payload.headers ?? o.headers)
    ? (payload.headers ?? o.headers)
    : []) as unknown[]) {
    const h = obj(entry);
    if (typeof h.name === "string" && typeof h.value === "string")
      headers[h.name.toLowerCase()] = h.value;
  }
  const text = (value: string) =>
    sanitizeHtml(
      value.replace(/<\s*br\s*\/?>|<\/\s*(p|div|li|tr|h[1-6])\s*>/gi, "\n"),
      {
        allowedTags: [],
        allowedAttributes: {},
        nonTextTags: [
          "script",
          "style",
          "textarea",
          "option",
          "iframe",
          "object",
        ],
      },
    )
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();
  const plain: string[] = [],
    html: string[] = [];
  let budget = 100;
  function part(value: unknown, depth = 0) {
    if (depth > 12 || --budget < 0) return;
    const p = obj(value);
    if (p.filename || obj(p.body).attachmentId) return;
    const data = str(obj(p.body).data);
    if (
      data &&
      data.length <= 200000 &&
      /^[A-Za-z0-9_\-+/]*={0,2}$/.test(data) &&
      typeof Buffer !== "undefined"
    ) {
      const decoded = Buffer.from(data, "base64url").toString("utf8");
      if (p.mimeType === "text/plain") plain.push(decoded);
      if (p.mimeType === "text/html") html.push(text(decoded));
    }
    if (Array.isArray(p.parts))
      p.parts.slice(0, 50).forEach((v) => part(v, depth + 1));
  }
  part(payload);
  const body = (
    plain.join("\n\n") ||
    html.join("\n\n") ||
    str(o.messageText) ||
    str(o.body) ||
    (str(o.html ?? o.body_html) ? text(String(o.html ?? o.body_html)) : "")
  ).slice(0, 60000);
  const sender = str(o.sender ?? o.from) ?? headers.from;
  const match = sender?.match(/^\s*"?([^"<>]*?)"?\s*<([^<>\s]+@[^<>\s]+)>\s*$/);
  const email =
    match?.[2] ??
    (sender && /^[^\s<>]+@[^\s<>]+$/.test(sender) ? sender : undefined);
  const rawDate =
    o.internalDate ?? o.messageTimestamp ?? o.receivedAt ?? headers.date;
  const date =
    rawDate !== undefined
      ? new Date(
          /^\d+$/.test(String(rawDate)) ? Number(rawDate) : String(rawDate),
        )
      : undefined;
  const id = str(o.messageId ?? o.id);
  return {
    subject: str(o.subject) || headers.subject || "(No subject)",
    senderName: match?.[1]?.trim() || (sender && !email ? sender : undefined),
    senderEmail: email,
    receivedAt:
      date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined,
    unread: Array.isArray(o.labelIds)
      ? o.labelIds.includes("UNREAD")
      : typeof o.isUnread === "boolean"
        ? o.isUnread
        : undefined,
    body,
    preview: text(str(o.snippet) || body)
      .replace(/\s+/g, " ")
      .slice(0, 280),
    messageId: id,
    threadId: str(o.threadId),
  };
}
