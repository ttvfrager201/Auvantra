import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  discoverAuthorizedTools,
  generate,
  workflowServices,
} from "../workflows/services";
import { rankAppTools } from "../app-tool-result";
import { z } from "zod";
import { stableToolKey } from "../chat-tool-cache";
import type { WorkflowServices } from "../workflows/engine";
export function autonomousServices(database: SupabaseClient): WorkflowServices {
  const selections = new Map<string, string[]>();
  return {
    ...workflowServices(database),
    async discover(definition, signal, user, meter) {
      if (!user)
        throw new Error(
          "Authenticated identity is required for capability discovery.",
        );
      const key = stableToolKey([
        user.orgId,
        user.id,
        definition.employeeId,
        definition.purpose,
        definition.accounts,
      ]);
      let selected = selections.get(key);
      if (!selected) {
        const toolkits = [
          ...new Set(definition.accounts.map((a) => a.toolkit)),
        ];
        const selection =
          toolkits.length <= 1
            ? { toolkits }
            : await generate(
                {
                  objective: definition.purpose,
                  connectedToolkits: toolkits,
                  rules:
                    "Select only connected toolkits relevant to the objective, including source and destination apps. Do not search unrelated apps. Return an empty list if none can help. This selects candidates, not authorization.",
                },
                z.object({
                  toolkits: z
                    .array(z.enum(toolkits as [string, ...string[]]))
                    .max(20),
                }),
                signal,
                meter,
              );
        selected = selection.toolkits;
        if (selections.size >= 100)
          selections.delete(selections.keys().next().value!);
        selections.set(key, selected);
      }
      const result = await Promise.all(
        definition.accounts
          .filter((a) => selected.includes(a.toolkit))
          .map(async (account) => {
            const { tools } = await discoverAuthorizedTools(
              user,
              account.toolkit,
              definition.employeeId,
              definition.purpose,
              signal,
              account.accountId,
            );
            return rankAppTools(tools, definition.purpose)
              .slice(0, 12)
              .map((t) => ({
                toolkit: account.toolkit,
                slug: t.slug,
                name: t.name,
                description: (t.description || "").slice(0, 800),
              }));
          }),
      );
      return result.flat();
    },
  };
}
