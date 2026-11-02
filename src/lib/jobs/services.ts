import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { discoverWorkflowTools, workflowServices } from "../workflows/services";
import type { WorkflowServices } from "../workflows/engine";
export function autonomousServices(database: SupabaseClient): WorkflowServices {
  const cache = new Map<string, { expires: number; tools: unknown }>();
  return {
    ...workflowServices(database),
    async discover(definition, signal) {
      const key =
        definition.employeeId +
        ":" +
        definition.purpose +
        ":" +
        definition.accounts.map((a) => a.accountId).join(",");
      const saved = cache.get(key);
      if (saved && saved.expires > Date.now()) return saved.tools;
      const result = await Promise.all(
        definition.accounts.map(async (account) =>
          (
            await discoverWorkflowTools(
              account.toolkit,
              definition.purpose,
              signal,
            )
          ).map((t) => ({
            toolkit: account.toolkit,
            slug: t.slug,
            name: t.name,
            description: (t.description || "").slice(0, 800),
          })),
        ),
      );
      const tools = result.flat().slice(0, 100);
      if (cache.size >= 100) cache.delete(cache.keys().next().value!);
      cache.set(key, { expires: Date.now() + 60000, tools });
      return tools;
    },
  };
}
