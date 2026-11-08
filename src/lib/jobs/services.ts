import { discoverBatchCapability } from "../batch/capabilities";
import { needsToolApproval } from "../tool-approval";
import { employeeRequest } from "../employee-intent";
import { verifyInternalEmployeeAction } from "../internal-employees";
import { agentError, toAgent, type AgentRow } from "../supabase/agents";
import { WorkflowFault } from "../workflows/engine";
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
  const base = workflowServices(database);
  return {
    ...base,
    async prepare(user, step, context, signal, meter) {
      if (step.toolkit !== "agentos")
        return base.prepare(user, step, context, signal, meter);
      verifyInternalEmployeeAction(user, user.orgId, step.arguments);
      return {
        toolkit: "agentos",
        tool: "AGENTOS_CREATE_EMPLOYEES",
        accountId: user.orgId,
        version: "v1",
        args: step.arguments,
        write: true,
        approval: true,
      };
    },
    async authorize(user, step, action, signal, definition, authorization) {
      if (action.toolkit !== "agentos")
        return base.authorize(
          user,
          step,
          action,
          signal,
          definition,
          authorization,
        );
      const input = verifyInternalEmployeeAction(
        user,
        action.accountId,
        action.args,
      );
      const capacity = await database.rpc("check_employee_creation_capacity", {
        p_organization_id: user.orgId,
        p_actor_id: user.id,
        p_names: input.names,
        p_request_key: `job:${input.requestKey}`,
      });
      if (capacity.error) {
        try {
          agentError(capacity.error);
        } catch (error) {
          throw new WorkflowFault(
            error instanceof Error
              ? error.message
              : "Employee capacity could not be verified.",
            false,
            true,
          );
        }
      }
      if (
        action.tool !== "AGENTOS_CREATE_EMPLOYEES" ||
        !action.write ||
        !action.approval ||
        input.objective !==
          (definition?.originalObjective || definition?.purpose) ||
        !definition?.accounts.some(
          (a) => a.toolkit === "agentos" && a.accountId === user.orgId,
        )
      )
        throw new WorkflowFault(
          "The internal employee action exceeds the approved workspace request.",
          false,
          true,
        );
    },
    async execute(user, action, signal) {
      if (action.toolkit !== "agentos")
        return base.execute(user, action, signal);
      const input = verifyInternalEmployeeAction(
        user,
        action.accountId,
        action.args,
      );
      if (
        action.tool !== "AGENTOS_CREATE_EMPLOYEES" ||
        !action.approval ||
        !action.write
      )
        throw new WorkflowFault(
          "Invalid internal employee action.",
          false,
          true,
        );
      const { data, error } = await database.rpc(
        "create_agents_batch_for_owner",
        {
          p_organization_id: user.orgId,
          p_actor_id: user.id,
          p_names: input.names,
          p_request_key: `job:${input.requestKey}`,
        },
      );
      if (error) agentError(error);
      return {
        successful: true,
        data: {
          employees: (data as AgentRow[]).map(toAgent),
          count: (data as AgentRow[]).length,
        },
        checkedAt: new Date().toISOString(),
      };
    },
    async discover(definition, signal, user, meter, context) {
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
      if (context?.recovery?.length)
        selected = [...new Set(definition.accounts.map((a) => a.toolkit))];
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
            const recovery =
              context?.recovery?.filter(
                (r) => r.accountId === account.accountId,
              ) || [];
            const ranked = rankAppTools(tools, definition.purpose);
            // Write-oriented ranking must not hide the reads needed to locate a destination.
            const destinationReads =
              employeeRequest(
                definition.originalObjective || definition.purpose,
              )?.operation === "external_employee_records" &&
              account.toolkit === "monday"
                ? rankAppTools(tools, "list get boards workspace")
                    .filter(
                      (t) =>
                        !needsToolApproval(t.slug) &&
                        /\bboards?\b/i.test(
                          `${t.slug.replaceAll("_", " ")} ${t.name}`,
                        ),
                    )
                    .slice(0, 3)
                : [];

            // Keep schema-repair candidates, but expose alternatives to failed capabilities.
            const failed = new Set(
              recovery
                .filter(
                  (r) =>
                    r.strategy !== "schema_arguments" &&
                    r.strategy !== "retry_read",
                )
                .map((r) => r.fromTool),
            );
            return [
              ...new Map(
                [
                  ...tools.filter((t) => discoverBatchCapability(t).verified),
                  ...destinationReads,
                  ...ranked.filter((t) => !failed.has(t.slug)),
                  ...ranked.filter((t) => failed.has(t.slug)),
                ].map((t) => [t.slug, t]),
              ).values(),
            ]
              .slice(0, recovery.length ? 24 : 12)
              .map((t) => ({
                toolkit: account.toolkit,
                slug: t.slug,
                name: t.name,
                description: (t.description || "").slice(0, 800),
                batchCapability: discoverBatchCapability(t),
              }));
          }),
      );
      return result.flat();
    },
  };
}
