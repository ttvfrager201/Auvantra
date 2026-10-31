import "server-only";
import { chatWorkflow } from "./workflows/chat";
import { normalizeToolResult } from "./tool-result";
import { permissionMode } from "./integration-permissions";
import { createClient } from "./supabase/server";
import {
  needsToolApproval,
  requiresSensitiveConfirmation,
  signToolApproval,
} from "./tool-approval";
import { getComposio, composioUserId } from "./composio";
import { integrationCatalog, connectedIntegrations } from "./integrations";
import { db } from "./db";
import { executeOnce } from "./app-executions";
import { toolResultPayload, rankAppTools } from "./app-tool-result";
import type { Viewer } from "./types";
import type { ChatToolServices } from "./chat-tools";
import {
  confirmedToolResult,
  validateToolArguments,
  toolFailureMessage,
} from "./workflows/tool-contract";

export function chatToolServices(
  viewer: Viewer,
  signal: AbortSignal,
  turn?: { conversationId: string; requestId: string },
  approvedTool?: {
    slug: string;
    args: Record<string, unknown>;
    accountId: string;
  },
): ChatToolServices {
  return {
    workflow: (input) => chatWorkflow(viewer, turn, input, signal),
    catalog: integrationCatalog,
    connected: async () => (await connectedIntegrations(viewer)).connected,
    discover: async (toolkits, query) => {
      const tools = await getComposio().tools.getRawComposioTools(
        { toolkits, search: query, limit: 1000 },
        undefined,
        { signal },
      );
      return rankAppTools(tools, query)
        .slice(0, 12)
        .map((tool) => ({
          slug: tool.slug,
          name: tool.name,
          description: tool.description || "",
          toolkit: tool.toolkit?.slug || "",
        }));
    },
    describe: async (slug) => {
      const tool = await getComposio().tools.getRawComposioToolBySlug(
        slug,
        undefined,
        { signal },
      );
      return {
        slug: tool.slug,
        name: tool.name,
        description: tool.description || "",
        toolkit: tool.toolkit?.slug || "",
        version: tool.version || "",
        inputParameters: tool.inputParameters || {
          type: "object",
          properties: {},
        },
      };
    },
    execute: async (tool, args) => {
      if (!turn)
        return {
          successful: false,
          error: "No authenticated chat turn is available for execution.",
        };
      if (!tool.version || tool.version === "latest")
        return {
          successful: false,
          error:
            "The tool's exact version could not be verified. Discover its schema again.",
        };
      try {
        validateToolArguments(tool.inputParameters, args);
      } catch (error) {
        return { successful: false, error: (error as Error).message };
      }
      // Resolve credentials afresh, on the server, immediately before every call.
      // Never accept account IDs, user identity, or authentication from Gemini.
      const accounts = await getComposio().connectedAccounts.list(
        {
          userIds: [composioUserId(viewer)],
          toolkitSlugs: [tool.toolkit],
          statuses: ["ACTIVE"],
          accountType: "PRIVATE",
          limit: 100,
        },
        { signal },
      );
      const active = accounts.items.filter(
        (account) =>
          account.toolkit.slug === tool.toolkit &&
          account.status === "ACTIVE" &&
          !account.isDisabled,
      );
      if (active.length !== 1 || accounts.nextCursor)
        return {
          successful: false,
          error: active.length
            ? "Multiple accounts are connected for this app. Choose one account in Integrations before executing this action."
            : "This app is no longer connected. Ask the user to reconnect it.",
        };
      const database = await createClient();
      const conversation = await database
        .from("chat_conversations")
        .select("agent_id,pending_request")
        .eq("id", turn.conversationId)
        .eq("user_id", viewer.id)
        .eq("organization_id", viewer.orgId)
        .single();
      if (
        !conversation.data ||
        (!approvedTool && conversation.data.pending_request !== turn.requestId)
      )
        return {
          successful: false,
          error: "This chat action was stopped or is no longer active.",
        };
      const mode = permissionMode(
        db(),
        viewer,
        active[0].id,
        conversation.data.agent_id,
      );
      if (mode === "block")
        return {
          successful: false,
          error:
            "Actions for this account and AI employee are blocked in Integrations.",
        };
      if (mode === "read" && needsToolApproval(tool.slug))
        return {
          successful: false,
          error:
            "This employee has read-only access to this account. Change permissions in Integrations to allow changes.",
        };
      if (approvedTool && approvedTool.accountId !== active[0].id)
        return {
          successful: false,
          error: "The connected account changed. Request a new approval.",
        };
      if (
        needsToolApproval(tool.slug) &&
        (mode !== "allow" || requiresSensitiveConfirmation(tool.slug)) &&
        !(
          approvedTool?.slug === tool.slug &&
          JSON.stringify(approvedTool.args) === JSON.stringify(args)
        )
      ) {
        return {
          successful: false,
          error:
            "Approval required. Review the exact action and parameters before execution.",
          approval: {
            token: signToolApproval({
              accountId: active[0].id,
              org: viewer.orgId,
              user: viewer.id,
              ...turn,
              tool: tool.slug,
              version: tool.version,
              args,
              expires: Date.now() + 10 * 60 * 1000,
            }),
            arguments: JSON.stringify(args, null, 2),
          },
        };
      }
      signal.throwIfAborted();
      return executeOnce(
        db(),
        { organizationId: viewer.orgId, userId: viewer.id, ...turn },
        tool.slug,
        args,
        async () => {
          signal.throwIfAborted();
          // Disable transport retries: an uncertain write must not be sent twice.
          const result = await getComposio()
            .getClient()
            .withOptions({ maxRetries: 0 })
            .tools.execute(
              tool.slug,
              {
                user_id: composioUserId(viewer),
                connected_account_id: active[0].id,
                version: tool.version,
                arguments: args,
              },
              { signal },
            );
          return {
            ...toolResultPayload({
              data: result.data,
              successful: confirmedToolResult(result),
              error: confirmedToolResult(result)
                ? undefined
                : toolFailureMessage(result, tool.toolkit),
              logId: result.log_id,
            }),
            presentation: normalizeToolResult(result.data),
            checkedAt: new Date().toISOString(),
          };
        },
      );
    },
  };
}
