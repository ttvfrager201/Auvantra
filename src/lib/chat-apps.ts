import { z } from "zod";
import { normalizedResultSchema } from "./tool-result";

export const chatAppSchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9_-]{1,100}$/),
    name: z.string().min(1).max(150),
    description: z.string().max(500),
    logo: z.string().max(1000),
    reason: z.string().max(350),
    tools: z.number().int().nonnegative(),
    connected: z.boolean(),
    noAuth: z.boolean(),
  })
  .strict();
export const chatAppsSchema = z.array(chatAppSchema).max(4);
export type ChatApp = z.infer<typeof chatAppSchema>;

export const chatReceiptSchema = z
  .object({
    tool: z.string().max(200),
    name: z.string().max(200),
    toolkit: z.string().max(100),
    logo: z.string().max(2048).optional(),
    successful: z.boolean(),
    executionState: z.enum(["unconfirmed", "queued", "expired"]).optional(),
    at: z.string(),
    logId: z.string().max(200).optional(),
    preview: z.string().max(1200),
    result: normalizedResultSchema.optional(),
    approval: z
      .object({
        token: z.string().max(30000),
        arguments: z.string().max(16000),
      })
      .optional(),
    error: z.string().max(700).optional(),
  })
  .strict();
export const chatReceiptsSchema = z.array(chatReceiptSchema).max(12);
export type ChatReceipt = z.infer<typeof chatReceiptSchema>;

// Versioned rich assistant content fits the existing persisted content column.
// Older plain-text messages remain readable, with no database migration needed.
const PREFIX = "[agentos-message-v1]\n";
const storedSchema = z
  .object({
    text: z.string().max(20000),
    apps: chatAppsSchema,
    receipts: chatReceiptsSchema.optional(),
  })
  .strict();
export function encodeAssistantContent(
  text: string,
  apps: ChatApp[],
  receipts: ChatReceipt[] = [],
) {
  if (!apps.length && !receipts.length && !text.startsWith(PREFIX)) return text;
  const rich = storedSchema.parse({
    text,
    apps,
    ...(receipts.length ? { receipts } : {}),
  });
  let value = PREFIX + JSON.stringify(rich);
  if (value.length > 24000 && rich.receipts) {
    rich.receipts = rich.receipts.map((receipt) => ({
      ...receipt,
      preview: "",
      result: receipt.result
        ? {
            ...receipt.result,
            items: receipt.result.items.slice(0, 3).map((item) => ({
              ...item,
              fields: item.fields.slice(0, 3),
              email: item.email
                ? { ...item.email, body: item.email.body.slice(0, 1500) }
                : undefined,
              description: item.description?.slice(0, 150),
            })),
            notice:
              "Saved view reduced to fit conversation storage. Ask for a narrower result to retrieve more.",
          }
        : undefined,
    }));
    value = PREFIX + JSON.stringify(rich);
  }
  if (value.length > 24000 && rich.receipts) {
    rich.receipts = rich.receipts.map((receipt) => ({
      ...receipt,
      result: undefined,
      preview:
        "Result omitted from saved view to fit storage. Retrieve fewer records for a complete view.",
    }));
    value = PREFIX + JSON.stringify(rich);
  }
  if (value.length > 24000)
    throw new Error(
      "Chat reply exceeds storage budget. Ask for a smaller result.",
    );
  return value;
}
export function decodeAssistantContent(content: string): {
  content: string;
  apps: ChatApp[];
  receipts?: ChatReceipt[];
} {
  if (content.startsWith(PREFIX)) {
    try {
      const value = storedSchema.parse(
        JSON.parse(content.slice(PREFIX.length)),
      );
      return {
        content: value.text,
        apps: value.apps,
        ...(value.receipts ? { receipts: value.receipts } : {}),
      };
    } catch {
      /* Preserve legacy or malformed text without interpreting it. */
    }
  }
  return { content, apps: [] };
}
