import { z } from "zod";
import { extractEmail } from "./email-result";
import { boundedToolData } from "./app-tool-result";

export function safeExternalUrl(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    /[\u0000-\u0020\u007f]/.test(value)
  )
    return;
  try {
    const url = new URL(value);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return;
    return url.href;
  } catch {
    return;
  }
}
const field = z.object({
  label: z.string().max(100),
  value: z.string().max(600),
});
export const resultItemSchema = z.object({
  kind: z.enum(["resource", "message", "task", "record", "metric"]),
  title: z.string().max(400),
  description: z.string().max(800).optional(),
  url: z
    .string()
    .refine((v) => !!safeExternalUrl(v))
    .optional(),
  status: z.string().max(100).optional(),
  fields: z.array(field).max(12),
  email: z
    .object({
      senderName: z.string().optional(),
      senderEmail: z.string().optional(),
      receivedAt: z.string().optional(),
      unread: z.boolean().optional(),
      body: z.string().max(60000),
      preview: z.string().max(280),
      messageId: z.string().optional(),
      threadId: z.string().optional(),
    })
    .optional(),
});
export const normalizedResultSchema = z.object({
  version: z.literal(1),
  items: z.array(resultItemSchema).max(25),
  notice: z.string().max(300).optional(),
});
export type ResultItem = z.infer<typeof resultItemSchema>;
export type NormalizedResult = z.infer<typeof normalizedResultSchema>;
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
export const fieldLabel = (s: string) =>
  s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ");
/** Transport metadata belongs to the execution layer, never to result cards. */
export function isTechnicalResultField(label: string): boolean {
  const key = label.toLowerCase().replace(/[^a-z0-9]/g, "");
  return [
    "id",
    "boardid",
    "workspaceid",
    "itemid",
    "accountid",
    "hierarchytype",
    "boardkind",
    "schema",
    "inputparameters",
    "kind",
    "incompletesearch",
    "resultsizeestimate",
    "payload",
    "headers",
    "raw",
    "bodydata",
    "historyid",
    "sizeestimate",
    "nextpagetoken",
    "previouspagetoken",
    "prevpagetoken",
    "pagetoken",
    "nextcursor",
    "previouscursor",
    "prevcursor",
    "cursor",
    "pagination",
    "paging",
    "pageinfo",
    "continuationtoken",
    "nextlink",
    "odatanextlink",
    "odatacontext",
    "etag",
    "requestid",
    "traceid",
    "logid",
  ].includes(key);
}
function display(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v !== "object") {
    const value = String(v);
    if (/^\s*[\[{]/.test(value)) return "Additional details available";
    return value.slice(0, 600);
  }
  if (Array.isArray(v)) return v.map(display).join(", ").slice(0, 600);
  const o = object(v);
  return String(
    o.plain_text ??
      object(o.text).content ??
      o.name ??
      o.displayName ??
      o.email ??
      (typeof o.text === "string" ? o.text : "Additional details available"),
  ).slice(0, 600);
}
function pick(o: Record<string, unknown>, keys: string[]) {
  return keys
    .map((k) => o[k])
    .find((v) => v !== undefined && v !== null && v !== "");
}
/** Shape-based adapters apply to every toolkit. No model-generated record metadata. */
export function normalizeToolResult(
  input: unknown,
  options: { truncated?: boolean } = {},
): NormalizedResult {
  const envelope = object(input);
  if (envelope.truncated === true && typeof envelope.preview === "string")
    return {
      version: 1,
      items: [],
      notice:
        "This earlier response was cut off before its records could be preserved. Ask for fewer records to load readable results.",
    };
  let shortened = options.truncated === true;
  const data = boundedToolData(input, 0, {
    maxString: 200000,
    maxDepth: 20,
    onTruncate: () => {
      shortened = true;
    },
  });
  let remaining = 300;
  const items: ResultItem[] = [];
  let omitted = false;
  function visit(value: unknown, label: string, depth: number) {
    if (--remaining < 0 || depth > 7 || items.length >= 25) {
      omitted = true;
      return;
    }
    if (typeof value === "string" && /^[\s]*[\[{]/.test(value)) {
      try {
        visit(JSON.parse(value), label, depth + 1);
        return;
      } catch {
        return;
      }
    }
    if (Array.isArray(value)) {
      value.forEach((v) => visit(v, label, depth + 1));
      return;
    }
    const o = Object.fromEntries(
      Object.entries(object(value)).filter(
        ([key]) => !isTechnicalResultField(key),
      ),
    );
    const email = extractEmail(object(value));
    if (email) {
      const { subject, ...details } = email;
      const providedUrl = safeExternalUrl(o.display_url);
      const gmailUrl =
        email.messageId && /^[a-zA-Z0-9_-]+$/.test(email.messageId)
          ? `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(email.messageId)}`
          : undefined;
      items.push({
        kind: "message",
        title: subject.slice(0, 400),
        email: details,
        description: email.preview,
        status: email.unread === true ? "Unread" : undefined,
        url: providedUrl || gmailUrl,
        fields: email.senderEmail
          ? [{ label: "From", value: email.senderEmail.slice(0, 600) }]
          : [],
      });
      return;
    }
    // Common semantic shapes shared by email APIs and rich-text document APIs.
    const headers = object(o.payload).headers ?? o.headers;
    if (Array.isArray(headers))
      for (const h of headers) {
        const header = object(h);
        if (
          typeof header.name === "string" &&
          ["subject", "from", "to", "date"].includes(
            header.name.toLowerCase(),
          ) &&
          typeof header.value === "string"
        )
          o[header.name.toLowerCase()] ??= header.value;
      }
    for (const property of Object.values(object(o.properties))) {
      const rich = object(property);
      if (rich.type === "title" && Array.isArray(rich.title))
        o.title ??= rich.title
          .map(
            (part) =>
              object(part).plain_text ??
              object(object(part).text).content ??
              "",
          )
          .join("");
    }
    if (typeof o.messageText === "string") {
      o.subject ??= o.messageText
        .split(/\r?\n/)
        .find((line) => line.trim())
        ?.slice(0, 400);
      o.snippet ??= o.messageText.replace(/\s+/g, " ").slice(0, 280);
    }
    if (Array.isArray(o.labelIds) && o.labelIds.includes("UNREAD"))
      o.status ??= "Unread";
    value = value && typeof value === "object" ? o : value;
    const entries = Object.entries(o);
    const title = pick(o, [
      "subject",
      "title",
      "name",
      "full_name",
      "filename",
      "displayName",
      "login",
    ]);
    for (const [key, v] of entries) {
      if (typeof v === "string" && /^\s*[\[{]/.test(v)) {
        try {
          o[key] = JSON.parse(v);
        } catch {
          /* Invalid provider JSON is omitted. */
        }
      }
    }
    const recordEntries = Object.entries(o);
    const children = recordEntries.filter(
      ([, v]) => Array.isArray(v) || (v && typeof v === "object"),
    );
    // Unwrap provider envelopes and retain useful business summary values.
    if (!title && children.length) {
      for (const [key, v] of children) visit(v, fieldLabel(key), depth + 1);
      const scalars = recordEntries.filter(
        ([, v]) => v === null || typeof v !== "object",
      );
      if (!scalars.length) return;
      value = Object.fromEntries(scalars);
    }
    const record = object(value);
    const fields = Object.entries(record)
      .filter(
        ([key]) =>
          ![
            "body",
            "html",
            "body_html",
            "content",
            "description",
            "snippet",
            "messageText",
            "attachmentList",
            "labelIds",
            "messageId",
            "threadId",
            "display_url",
            "link_label",
          ].includes(key),
      )
      .slice(0, 12)
      .map(([key, v]) => ({
        label: fieldLabel(key).slice(0, 100),
        value: display(v),
      }));
    if (
      !Object.keys(record).length &&
      (value === undefined ||
        value === null ||
        (typeof value === "object" && !Array.isArray(value)))
    )
      return;
    const kind: ResultItem["kind"] =
      record.subject !== undefined || record.snippet !== undefined
        ? "message"
        : pick(record, [
              "assignee",
              "assignees",
              "due_date",
              "due_on",
              "dueDate",
              "priority",
            ]) !== undefined
          ? "task"
          : pick(record, [
                "mimeType",
                "webViewLink",
                "html_url",
                "filename",
                "sha",
              ]) !== undefined
            ? "resource"
            : !title &&
                fields.length &&
                Object.values(record).every((v) => typeof v === "number")
              ? "metric"
              : "record";
    const url = [
      "webViewLink",
      "display_url",
      "html_url",
      "web_url",
      "permalink",
      "url",
      "link",
    ]
      .map((k) => safeExternalUrl(record[k]))
      .find(Boolean);
    const description = pick(record, [
      "snippet",
      "description",
      "preview",
      "text",
      "body",
    ]);
    items.push({
      kind,
      title: display(title ?? label).slice(0, 400),
      ...(url ? { url } : {}),
      ...(description
        ? { description: display(description).slice(0, 800) }
        : {}),
      ...(record.status
        ? { status: display(record.status).slice(0, 100) }
        : {}),
      fields: fields.length
        ? fields
        : [{ label: "Value", value: display(value) }],
    });
  }
  visit(data, "Result", 0);
  return normalizedResultSchema.parse({
    version: 1,
    items: items.slice(0, 25),
    ...(shortened ||
    omitted ||
    items.length >= 25 ||
    JSON.stringify(data ?? null).length > 18000
      ? {
          notice:
            "Showing a bounded result. Ask for fewer records or narrower fields for more detail.",
        }
      : {}),
    ...(!items.length && !shortened ? { notice: "No records returned." } : {}),
  });
}

/** Historical receipts may contain the old lossy truncation envelope. */
export function cleanNormalizedResult(
  result: NormalizedResult,
): NormalizedResult {
  const cleaned = result.items.map((item) => ({
    ...item,
    title: /^\s*[\[{]/.test(item.title) ? "Result" : item.title,
    description:
      item.description && /^\s*[\[{]/.test(item.description)
        ? undefined
        : item.description,
    fields: item.fields.filter(
      (f) => !isTechnicalResultField(f.label) && !/^\s*[\[{]/.test(f.value),
    ),
  }));
  const items = cleaned.filter(
    (item) =>
      !item.fields.some(
        (field) =>
          field.label.toLowerCase().replace(/[^a-z]/g, "") === "truncated" &&
          field.value === "true",
      ),
  );
  return items.length === result.items.length
    ? { ...result, items }
    : {
        ...result,
        items,
        notice:
          "This earlier response was cut off before its records could be preserved. Ask for fewer records to load readable results.",
      };
}
