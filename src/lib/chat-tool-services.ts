import { chatKey } from "./runtime/ownership";
import { dispatchIntegrationAction } from "./integration-execution";
import { toolCapability } from "./tool-capability";
import { createInternalEmployees } from "./internal-employees";
import { employeeRequest } from "./employee-intent";
import { saveChatSource, assertChatReplySource } from "./chat-source-evidence";
import { reserveMessaging } from "./messaging-budget";
import { enforcePolicy, actionPolicy, invitationPolicy } from "./intent-policy";
import { requireSafeIntent, requireSafeActionIntent } from "./intent-gate";
import { executionDiagnostic } from "./execution-diagnostic";
import {
  bulkMailSend,
  bulkCampaignBlockedMessage,
} from "./mail-capability-policy";
import "server-only";
import { schemaFingerprint } from "./procedure-memory";
import { meterWorkspace, workspaceEntitlement } from "./billing";
import { assertApplicationAccess } from "./application-entitlements";
import { workerDatabase } from "./workflows/services";
import { WorkspaceUsage } from "./workspace-usage";
import { createHash } from "node:crypto";
import { authorizedCatalog, catalogLimit } from "./capability-catalog";
import { logDiscoveryDiagnostic } from "./discovery-diagnostic";
import {
  assertSheetReadScope,
  isSheetValueReader,
} from "./retrieval-capabilities";
import { routineAction } from "./workflows/policy";
import { leadCampaignObjective } from "./lead-preview";
import { observeToolResult } from "./tool-observation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chatToolCache, stableToolKey } from "./chat-tool-cache";
import { permissionRows } from "./integration-permissions";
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
  validateToolOutput,
  toolFailureMessage,
} from "./workflows/tool-contract";
import {
  resolveAndBindAccountIdentifiers,
  isOrganizationRejectionError,
  extractRejectedOrganizationId,
  recordIdentifierRejection,
} from "./account-identifier-resolver";

export function chatToolServices(
  viewer: Viewer,
  signal: AbortSignal,
  turn?: { conversationId: string; requestId: string },
  approvedTool?: {
    slug: string;
    args: Record<string, unknown>;
    accountId: string;
  },
  execution?: {
    database: SupabaseClient;
    readOnly: boolean;
    authorize?: () => Promise<void>;
    onOperation?: (operation: string, elapsedMs: number) => void;
  },
): ChatToolServices {
  const measure = async <T>(operation: string, run: () => Promise<T>) => {
    const started = Date.now();
    try {
      return await run();
    } finally {
      execution?.onOperation?.(operation, Date.now() - started);
    }
  };
  let authorized:
    | Promise<{
        connected: string[];
        expired: string[];
        scope: string;
        authConfigs: Record<string, string[]>;
        permissionModes: Record<
          string,
          import("./integration-permissions").ApprovalMode
        >;
      }>
    | undefined;
  const authorization = () =>
    (authorized ??= (async () => {
      const live = await measure("connection_lookup", () =>
        connectedIntegrations(viewer),
      );
      const database = execution?.database || (await createClient());
      const conversation = turn
        ? await database
            .from("chat_conversations")
            .select("agent_id")
            .eq("id", turn.conversationId)
            .eq("user_id", viewer.id)
            .eq("organization_id", viewer.orgId)
            .single()
        : undefined;
      if (turn && (conversation?.error || !conversation?.data))
        throw new Error(
          "Could not verify the current conversation authorization.",
        );
      const employee = conversation?.data?.agent_id;
      const rows = permissionRows(db(), viewer);
      const permissionModes: Record<
        string,
        import("./integration-permissions").ApprovalMode
      > = {};
      for (const account of live.accounts) {
        permissionModes[account.slug] = employee
          ? permissionMode(db(), viewer, account.id, employee)
          : "allow";
      }
      const accounts = live.accounts.filter(
        (a) => !employee || permissionModes[a.slug] !== "block",
      );
      const identity = stableToolKey([viewer.orgId, viewer.id, employee]);
      const scope = chatToolCache.scope(
        identity,
        stableToolKey({
          accounts: live.accounts.sort((a, b) => a.id.localeCompare(b.id)),
          permissions: rows.sort((a, b) =>
            stableToolKey(a).localeCompare(stableToolKey(b)),
          ),
        }),
      );
      const authConfigs: Record<string, string[]> = {};
      for (const account of accounts)
        if (account.authConfigId)
          (authConfigs[account.slug] ??= []).push(account.authConfigId);
      return {
        connected: [...new Set(accounts.map((a) => a.slug))],
        expired: live.expired || [],
        scope,
        authConfigs,
        permissionModes,
      };
    })());
  let objective = "";
  const metadataDefinitions = new Map<
    string,
    import("./chat-tools").AppToolDefinition
  >();
  const discover: ChatToolServices["discover"] = async (toolkits, query) => {
    if (objective) await requireSafeIntent(objective, signal);
    const auth = await authorization();
    const allowed = toolkits.filter((t) => auth.connected.includes(t)).sort();
    if (!allowed.length) return [];
    const definitions: import("./chat-tools").AppToolDefinition[] = [];
    const failures: unknown[] = [];

    const isReadQuery =
      !/send|reply|create|update|delete|prepare|draft|follow.?up|handle/i.test(
        query,
      ) ||
      /\b(?:list|get|fetch|search|read|view|find|show|check|what|recent|latest|invoices?|status)\b/i.test(
        query,
      );

    // Cache per toolkit, avoiding a combined provider result cap starving one app's tools.
    for (let offset = 0; offset < allowed.length; offset += 3) {
      const batch = await Promise.allSettled(
        allowed.slice(offset, offset + 3).map((toolkit) =>
          chatToolCache.get(
            auth.scope,
            "toolkit:" + toolkit + ":" + query.trim().toLowerCase(),
            async () => {
              const authConfigIds = auth.authConfigs[toolkit] || [];
              if (!authConfigIds.length) {
                throw new Error(
                  `The connected account's authorized tool configuration is unavailable for ${toolkit}.`,
                );
              }

              // Extract focused keywords for lexical query if query is conversational
              const normalizedWords = query
                .toLowerCase()
                .replace(/[^a-z0-9 ]/g, " ")
                .split(/\s+/)
                .filter(
                  (w) =>
                    w.length > 2 &&
                    ![
                      "can",
                      "you",
                      "please",
                      "what",
                      "are",
                      "our",
                      "the",
                      "show",
                      "check",
                      "with",
                      "from",
                      "for",
                      "about",
                    ].includes(w),
                );
              const focusedQuery =
                normalizedWords.slice(0, 3).join(" ") ||
                query.trim().slice(0, 50);

              // 1. Initial targeted catalog search
              let rawTools = await measure("metadata_discovery", () =>
                authorizedCatalog(
                  {
                    scope: auth.scope,
                    toolkit,
                    authConfigIds,
                    limit: 100,
                  },
                  (q) =>
                    getComposio().tools.getRawComposioTools(q, undefined, {
                      signal,
                    }),
                  focusedQuery,
                ),
              );

              let available = rawTools.filter(
                (t) =>
                  t.toolkit?.slug === toolkit &&
                  (!t.inputParameters || typeof t.inputParameters === "object"),
              );

              let candidateDefs = available.map((tool) => ({
                slug: tool.slug,
                capability: toolCapability(tool),
                name: tool.name,
                description: tool.description || "",
                toolkit,
                version: tool.version || "",
                inputParameters: (tool.inputParameters as Record<
                  string,
                  unknown
                >) || {
                  type: "object",
                  properties: {},
                },
              }));

              const hasRead = candidateDefs.some(
                (t) => t.capability?.effect === "READ",
              );

              // 2. UNIVERSAL DISCOVERY RECOVERY:
              // If user asked a read question and no read tools were found, or initial search missed:
              if (isReadQuery && !hasRead) {
                // Try semantic action variations (e.g. "list", "get", "fetch", or core noun)
                const semanticVariations = [
                  ...new Set([
                    ...normalizedWords.map((w) => `list ${w}`),
                    ...normalizedWords.map((w) => `get ${w}`),
                    ...normalizedWords,
                  ]),
                ].slice(0, 3);

                for (const variant of semanticVariations) {
                  const retryTools = await authorizedCatalog(
                    {
                      scope: auth.scope,
                      toolkit,
                      authConfigIds,
                      limit: 100,
                    },
                    (q) =>
                      getComposio().tools.getRawComposioTools(q, undefined, {
                        signal,
                      }),
                    variant,
                  );
                  const newMatches = retryTools.filter(
                    (t) =>
                      t.toolkit?.slug === toolkit &&
                      (!t.inputParameters ||
                        typeof t.inputParameters === "object") &&
                      !available.some((existing) => existing.slug === t.slug),
                  );
                  available.push(...newMatches);
                  for (const tool of newMatches) {
                    candidateDefs.push({
                      slug: tool.slug,
                      capability: toolCapability(tool),
                      name: tool.name,
                      description: tool.description || "",
                      toolkit,
                      version: tool.version || "",
                      inputParameters: (tool.inputParameters as Record<
                        string,
                        unknown
                      >) || {
                        type: "object",
                        properties: {},
                      },
                    });
                  }
                  if (
                    candidateDefs.some((t) => t.capability?.effect === "READ")
                  )
                    break;
                }

                // If still no read candidates, retrieve the connected toolkit's available catalog directly
                // (up to catalogLimit = 1000, without query restriction!)
                if (
                  !candidateDefs.some((t) => t.capability?.effect === "READ")
                ) {
                  const directCatalog = await authorizedCatalog(
                    {
                      scope: auth.scope,
                      toolkit,
                      authConfigIds,
                      limit: catalogLimit,
                    },
                    (q) =>
                      getComposio().tools.getRawComposioTools(q, undefined, {
                        signal,
                      }),
                  );
                  const fullMatches = directCatalog.filter(
                    (t) =>
                      t.toolkit?.slug === toolkit &&
                      (!t.inputParameters ||
                        typeof t.inputParameters === "object") &&
                      !available.some((existing) => existing.slug === t.slug),
                  );
                  available.push(...fullMatches);
                  for (const tool of fullMatches) {
                    candidateDefs.push({
                      slug: tool.slug,
                      capability: toolCapability(tool),
                      name: tool.name,
                      description: tool.description || "",
                      toolkit,
                      version: tool.version || "",
                      inputParameters: (tool.inputParameters as Record<
                        string,
                        unknown
                      >) || {
                        type: "object",
                        properties: {},
                      },
                    });
                  }
                }
              }

              // Sanitize and log discovery diagnostics
              const readCount = candidateDefs.filter(
                (t) => t.capability?.effect === "READ",
              ).length;
              const writeCount = candidateDefs.filter(
                (t) => t.capability?.effect === "WRITE",
              ).length;
              const unknownCount = candidateDefs.filter(
                (t) => t.capability?.effect === "UNKNOWN",
              ).length;

              logDiscoveryDiagnostic({
                toolkit,
                catalogCandidates: candidateDefs.length,
                filteredStages: [
                  {
                    stage: "toolkit_match",
                    removed: Math.max(0, rawTools.length - available.length),
                    reason: "Tools outside requested toolkit",
                  },
                ],
                classification: {
                  read: readCount,
                  write: writeCount,
                  unknown: unknownCount,
                },
                authorizationDecision:
                  auth.permissionModes[toolkit] === "block"
                    ? "blocked"
                    : auth.permissionModes[toolkit] === "read"
                      ? "read_only"
                      : "authorized",
                catalogTruncated: candidateDefs.length >= catalogLimit,
                geminiVisibleCandidates: Math.min(candidateDefs.length, 12),
              });

              return candidateDefs;
            },
          ),
        ),
      );
      for (const result of batch)
        if (result.status === "fulfilled") definitions.push(...result.value);
        else failures.push(result.reason);
      signal.throwIfAborted();
    }
    if (!definitions.length && failures.length)
      throw new Error(
        "Authorized tool discovery failed: " +
          executionDiagnostic(failures[0]).message,
      );
    definitions.forEach((d) => metadataDefinitions.set(d.slug, d));
    return rankAppTools(definitions, query)
      .slice(0, 12)
      .map(({ slug, name, description, toolkit }) => ({
        slug,
        name,
        description,
        toolkit,
      }));
  };
  const describe: NonNullable<ChatToolServices["describe"]> = async (slug) => {
    const auth = await authorization();
    const known = metadataDefinitions.get(slug);
    if (
      known?.version &&
      known.version !== "latest" &&
      auth.connected.includes(known.toolkit)
    )
      return known;
    const definition = await chatToolCache.get(
      auth.scope,
      "schema:" + slug,
      async () => {
        let tool: any;
        try {
          tool = await measure("schema_lookup", () =>
            getComposio().tools.getRawComposioToolBySlug(slug, undefined, {
              signal,
            }),
          );
        } catch (error) {
          const diag = executionDiagnostic(error);
          if (
            diag.kind === "missing_information" ||
            /not found|404/i.test(diag.message)
          ) {
            throw new Error(
              `Tool "${slug}" is not present in the provider catalog.`,
            );
          }
          throw error;
        }
        if (!tool || !tool.slug) {
          throw new Error(
            `Tool "${slug}" is not present in the provider catalog.`,
          );
        }
        if (!tool.inputParameters || typeof tool.inputParameters !== "object")
          throw new Error(
            "This provider did not supply a usable input schema. No action can be dispatched safely.",
          );
        const toolkitSlug = tool.toolkit?.slug || "";
        if (!auth.connected.includes(toolkitSlug)) {
          if (auth.expired.includes(toolkitSlug)) {
            throw new Error(
              `The connected account for "${toolkitSlug}" has expired. Please reconnect it in Integrations.`,
            );
          }
          if (auth.permissionModes[toolkitSlug] === "block") {
            throw new Error(
              `Access to "${toolkitSlug}" is blocked for this AI employee in Integrations.`,
            );
          }
          throw new Error(
            `This tool belongs to "${toolkitSlug}", which is not connected.`,
          );
        }
        return {
          slug: tool.slug,
          capability: toolCapability(tool),
          name: tool.name,
          description: tool.description || "",
          toolkit: toolkitSlug,
          version: tool.version || "",
          inputParameters: (tool.inputParameters as Record<
            string,
            unknown
          >) || {
            type: "object",
            properties: {},
          },
        };
      },
    );
    if (!auth.connected.includes(definition.toolkit)) {
      if (auth.expired.includes(definition.toolkit)) {
        throw new Error(
          `The connected account for "${definition.toolkit}" has expired. Please reconnect it in Integrations.`,
        );
      }
      throw new Error("This tool is no longer authorized.");
    }
    metadataDefinitions.set(definition.slug, definition);
    return definition;
  };
  return {
    prepare: async (question) => {
      objective = question;
      await requireSafeIntent(objective, signal);
      if (employeeRequest(question)?.operation === "internal_employee_creation")
        return { connected: [], definitions: [] };
      const auth = await authorization();
      // A multi-app objective may name Gmail while its source is Sheets. Rank all authorized capabilities.
      const normalized = question.toLowerCase().replace(/[^a-z0-9]/g, "");
      const explicit = auth.connected.filter((toolkit) =>
        normalized.includes(toolkit.replace(/[^a-z0-9]/g, "")),
      );
      const readQuestion =
        !/send|reply|create|update|delete|prepare|draft|follow.?up|handle/i.test(
          question,
        );
      const selected =
        readQuestion && explicit.length ? explicit : auth.connected;
      const query = question;
      await discover(selected, query);
      let candidates = [...metadataDefinitions.values()].filter(
        (t) =>
          selected.includes(t.toolkit) &&
          (!readQuestion || t.capability?.effect === "READ"),
      );

      // Discovery recovery for prepare: if read question and no candidates yet
      if (readQuestion && !candidates.length && selected.length) {
        for (const toolkit of selected) {
          await discover([toolkit], "");
          candidates = [...metadataDefinitions.values()].filter(
            (t) =>
              selected.includes(t.toolkit) &&
              (!readQuestion || t.capability?.effect === "READ"),
          );
          if (candidates.length) break;
        }
      }

      const ranked = rankAppTools(candidates, query);
      // Give dependencies in different apps a chance without expanding the prompt.
      const firstPerApp = [
        ...new Map(
          ranked.map((t) => [
            t.toolkit,
            ranked.find((r) => r.toolkit === t.toolkit)!,
          ]),
        ).values(),
      ];
      const reads = [
        ...new Map(
          [...firstPerApp, ...ranked].map((t) => [t.slug, t]),
        ).values(),
      ].slice(0, 4);
      const prepared = await Promise.allSettled(
        reads.map((t) => describe(t.slug)),
      );
      const definitions = prepared.flatMap((r) =>
        r.status === "fulfilled" ? [r.value] : [],
      );
      return {
        connected: auth.connected,
        definitions,
        authorizationKey: createHash("sha256").update(auth.scope).digest("hex"),
      };
    },
    createEmployees: async (input) => {
      if (!turn || execution?.readOnly)
        throw new Error(
          "Internal employee creation requires an active owner chat request.",
        );
      await execution?.authorize?.();
      const database = execution?.database || (await createClient());
      const active = await database
        .from("chat_conversations")
        .select("pending_request")
        .eq("id", turn.conversationId)
        .eq("organization_id", viewer.orgId)
        .eq("user_id", viewer.id)
        .single();
      if (active.error || active.data?.pending_request !== turn.requestId)
        throw new Error("This chat request is no longer active.");
      const original = await database
        .from("chat_messages")
        .select("content")
        .eq("conversation_id", turn.conversationId)
        .eq("request_id", turn.requestId)
        .eq("role", "user")
        .single();
      if (original.error || !original.data)
        throw new Error(
          "The original employee creation request could not be verified.",
        );
      // Cookie-authenticated client preserves auth.uid(); never substitute service-role authorization.
      return createInternalEmployees(
        await createClient(),
        viewer,
        original.data.content,
        input,
        turn.requestId,
      );
    },
    workflow: (input) =>
      execution?.readOnly
        ? Promise.resolve({
            error:
              "Background chat continuation supports reads only. Request changes in chat for review.",
          })
        : chatWorkflow(viewer, turn, input, signal),
    catalog: integrationCatalog,
    connected: async () => (await authorization()).connected,
    expired: async () => (await authorization()).expired,
    discover,
    describe,
    resolveIdentifiers: async (tool, args) => {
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
      if (active.length === 0) {
        return { args, mutated: false, injected: {}, sanitized: {} };
      }
      return resolveAndBindAccountIdentifiers({
        toolkit: tool.toolkit,
        toolSlug: tool.slug,
        accountId: active[0].id,
        viewer,
        args,
        toolInputParameters: tool.inputParameters,
        signal,
      });
    },
    execute: async (tool, args) => {
      if (objective) await requireSafeIntent(objective, signal);

      await execution?.authorize?.();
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
        if (isSheetValueReader(tool)) assertSheetReadScope(objective, args);
      } catch (error) {
        return { successful: false, error: (error as Error).message };
      }
      const currentTool = await getComposio().tools.getRawComposioToolBySlug(
        tool.slug,
        undefined,
        { signal },
      );
      if (
        currentTool.version !== tool.version ||
        currentTool.toolkit?.slug !== tool.toolkit ||
        schemaFingerprint(currentTool.inputParameters) !==
          schemaFingerprint(tool.inputParameters)
      ) {
        const auth = await authorization();
        chatToolCache.invalidate(auth.scope, "schema:" + tool.slug);
        metadataDefinitions.delete(tool.slug);
        return {
          successful: false,
          schemaChanged: true,
          diagnostic: executionDiagnostic(
            "The tool schema changed. Retrieve its current schema before repairing arguments.",
            { tool: tool.slug, args },
          ),
          error:
            "The app's tool schema changed. Retrieve the current schema and prepare a fresh action for review.",
        };
      }
      const capability = toolCapability(currentTool);
      const write = capability.effect !== "READ";
      enforcePolicy(actionPolicy(tool.slug, args, write));
      if (execution?.readOnly && write)
        return {
          successful: false,
          error:
            "This operation is not a verified read. Request it in chat for review.",
        };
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
      if (active.length === 0) {
        const auth = await authorization();
        const isExpired = auth.expired.includes(tool.toolkit);
        return {
          successful: false,
          error: isExpired
            ? `The connected account for "${tool.toolkit}" has expired. Please reconnect it in Integrations.`
            : "This app is no longer connected. Ask the user to reconnect it.",
        };
      }
      if (active.length > 1 || accounts.nextCursor)
        return {
          successful: false,
          error:
            "Multiple accounts are connected for this app. Choose one account in Integrations before executing this action.",
        };
      const resolution = await resolveAndBindAccountIdentifiers({
        toolkit: tool.toolkit,
        toolSlug: tool.slug,
        accountId: active[0].id,
        viewer,
        args,
        toolInputParameters: tool.inputParameters,
        signal,
      });
      args = resolution.args;
      const database = execution?.database || (await createClient());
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
      if (!objective) {
        const original = await database
          .from("chat_messages")
          .select("content")
          .eq("conversation_id", turn.conversationId)
          .eq("request_id", turn.requestId)
          .eq("role", "user")
          .single();
        if (original.error || !original.data)
          throw new Error("Please start a fresh request before acting.");
        objective = original.data.content;
      }
      await requireSafeActionIntent(
        objective,
        objective,
        {
          tool: tool.slug,
          toolkit: tool.toolkit,
          args,
          write: write,
        },
        signal,
      );
      const invitation = invitationPolicy(objective, tool.slug, args);
      if (invitation) enforcePolicy(invitation);

      if (/^GMAIL_.*(SEND|REPLY)/.test(tool.slug)) {
        // Recover the original request on approval callbacks; approval never broadens its scope.
        if (!objective) {
          const original = await database
            .from("chat_messages")
            .select("content")
            .eq("conversation_id", turn.conversationId)
            .eq("request_id", turn.requestId)
            .eq("role", "user")
            .single();
          if (original.error || !original.data)
            return {
              successful: false,
              error:
                "The original email request could not be verified. Request fresh approval.",
            };
          objective = original.data.content;
        }
        if (leadCampaignObjective(objective) || bulkMailSend(objective, args))
          return {
            successful: false,
            error: bulkCampaignBlockedMessage,
          };
      }
      const evidenceAction = {
        tool: tool.slug,
        toolkit: tool.toolkit,
        version: tool.version!,
        accountId: active[0].id,
        args,
        write: write,
        approval: true,
      };
      assertChatReplySource(
        db(),
        { ...viewer, conversationId: turn.conversationId },
        evidenceAction,
      );
      await workspaceEntitlement(workerDatabase(), viewer);
      const configuredMode = permissionMode(
        db(),
        viewer,
        active[0].id,
        conversation.data.agent_id,
      );
      const mode = configuredMode;
      if (mode === "block")
        return {
          successful: false,
          error:
            "Actions for this account and AI employee are blocked in Integrations.",
        };
      if (mode === "read" && write)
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
        (requiresSensitiveConfirmation(tool.slug) ||
          (write &&
            (capability.effect === "UNKNOWN" ||
              mode !== "allow" ||
              !routineAction(tool.slug)))) &&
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
              schemaFingerprint: schemaFingerprint(tool.inputParameters),
              args,
              expires: Date.now() + 10 * 60 * 1000,
            }),
            arguments: JSON.stringify(args, null, 2),
          },
        };
      }
      signal.throwIfAborted();
      const executed = await executeOnce(
        db(),
        {
          organizationId: viewer.orgId,
          userId: viewer.id,
          ...turn,
          toolVersion: tool.version,
          accountId: active[0].id,
          readOnly: !write,
          signal,
        },
        tool.slug,
        args,
        async () => {
          signal.throwIfAborted();
          await assertApplicationAccess(workerDatabase(), viewer, tool.toolkit);
          await reserveMessaging(database, viewer, tool.slug, args, write);
          await meterWorkspace(
            workerDatabase(),
            viewer,
            "tool_calls",
            `chat:${turn.requestId}:${active[0].id}:${tool.slug}:${createHash("sha256").update(stableToolKey(args)).digest("hex")}`,
          );
          // Disable transport retries: an uncertain write must not be sent twice.
          const result = await measure("app_execution", () =>
            dispatchIntegrationAction(
              viewer,
              {
                tool: tool.slug,
                accountId: active[0].id,
                version: tool.version,
                args,
              },
              signal,
              {
                engine: "legacy",
                key: chatKey(viewer.id, turn.conversationId, turn.requestId),
                write,
              },
            ),
          );
          if (write && confirmedToolResult(result)) {
            try {
              validateToolOutput(capability.outputSchema, result.data);
            } catch {
              return {
                successful: false,
                outcomeUnknown: true,
                capability,
                error:
                  "The app response could not be verified against its output schema. Inspect the provider receipt before repeating a change.",
                logId: result.log_id,
              };
            }
          }
          if (write && confirmedToolResult(result) && !result.log_id)
            return {
              successful: false,
              outcomeUnknown: true,
              error:
                "The provider did not return a verifiable execution receipt. Inspect the destination; this action will not be repeated automatically.",
              toolVersion: tool.version,
              checkedAt: new Date().toISOString(),
            };
          if (confirmedToolResult(result) && result.log_id) {
            try {
              new WorkspaceUsage(db()).record(
                viewer.orgId,
                "verified_operations",
                result.log_id,
              );
            } catch {
              console.error(
                "Verified operation usage persistence unavailable.",
              );
            }
          }
          saveChatSource(
            db(),
            { ...viewer, conversationId: turn.conversationId },
            evidenceAction,
            { successful: confirmedToolResult(result), data: result.data },
          );
          if (
            !confirmedToolResult(result) &&
            isOrganizationRejectionError(result.error, result.data)
          ) {
            const rejectedOrgId = extractRejectedOrganizationId(
              args,
              result.error,
              result.data,
            );
            if (rejectedOrgId) {
              recordIdentifierRejection(
                tool.toolkit,
                active[0].id,
                "organization_id",
                rejectedOrgId,
                result.error,
                result.data,
              );
            }
          }
          return {
            capability,
            ...(resolution.diagnostic
              ? { identifierDiagnostics: resolution.diagnostic }
              : {}),
            ...toolResultPayload({
              data: result.data,
              successful: confirmedToolResult(result),
              error: confirmedToolResult(result)
                ? undefined
                : toolFailureMessage(result, tool.toolkit),
              logId: result.log_id,
            }),
            ...(!confirmedToolResult(result)
              ? {
                  diagnostic: executionDiagnostic(result, {
                    tool: tool.slug,
                    accountId: active[0].id,
                    args,
                  }),
                }
              : {}),
            accountId: active[0].id,
            observation: observeToolResult(result.data),
            toolVersion: tool.version,
            presentation: normalizeToolResult(result.data),
            checkedAt: new Date().toISOString(),
          };
        },
      );
      return { ...executed, capability };
    },
  };
}
