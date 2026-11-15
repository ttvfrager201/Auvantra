import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import type { createChatTools } from "../chat-tools";

/** Request-scoped bridge. Authorization, provider schemas, approval and receipts
 * remain enforced by the existing dispatcher; never share it across viewers.
 * No model client or scheduler is created here. */
export async function runMastraChatTool(
  tools: ReturnType<typeof createChatTools>,
  name: string,
  args: Record<string, unknown>,
) {
  const adapter = createTool({
    id: "authorized-workspace-tool",
    description:
      "Execute a dynamically discovered tool through workspace policy checks.",
    inputSchema: z
      .object({
        name: z.string().min(1),
        args: z.record(z.string(), z.unknown()),
      })
      .strict(),
    outputSchema: z.record(z.string(), z.unknown()),
    execute: async (input) => tools.run(input.name, input.args),
  });
  const result = await adapter.execute!({ name, args }, {});
  return z.record(z.string(), z.unknown()).parse(result);
}
