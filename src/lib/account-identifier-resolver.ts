import "server-only";
import { getComposio, composioUserId } from "./composio";
import type { Viewer } from "./types";

/**
 * Account-scoped provider parameter names (tenant / company / workspace).
 * These must be resolved and verified on the server from the connected account.
 * Model-generated values for these are never authoritative.
 */
export const ACCOUNT_SCOPED_PARAM_NAMES = new Set([
  "organization_id",
  "organizationId",
  "org_id",
  "orgId",
  "company_id",
  "companyId",
  "realmId",
  "workspace_id",
  "workspaceId",
]);

/**
 * Customer search or identifier parameter names.
 * These represent customers/clients of the tenant, distinct from tenant/org identifiers.
 * Organization IDs must NEVER be copied or injected into these fields.
 */
export const CUSTOMER_PARAM_NAMES = new Set([
  "search_text",
  "customer_name",
  "contact_name",
  "client_name",
  "customer_id",
  "customerId",
  "contact_id",
  "contactId",
  "client_id",
  "clientId",
  "search",
  "query",
]);

/**
 * Record identifier parameter names.
 */
export const RECORD_PARAM_NAMES = new Set([
  "invoice_id",
  "salesorder_id",
  "order_id",
  "payment_id",
  "item_id",
  "id",
]);

export interface AccessibleOrganization {
  organization_id: string;
  name?: string;
  is_default_org?: boolean;
  user_role?: string;
  raw?: Record<string, unknown>;
}

export interface ResolutionDiagnostic {
  invalidIdsSupplied?: Array<{
    param: string;
    value: unknown;
    reason: string;
    source: string;
  }>;
  sanitizedFields?: Record<string, { original: unknown; reason: string }>;
  verifiedCorrection?: string;
}

export interface ResolvedIdentifiersResult {
  args: Record<string, unknown>;
  mutated: boolean;
  injected: Record<string, string>;
  sanitized: Record<string, { original: unknown; reason: string }>;
  diagnostic?: ResolutionDiagnostic;
}

// In-memory cache of verified organizations per account: accountId -> AccessibleOrganization[]
const accessibleOrgsCache = new Map<
  string,
  { orgs: AccessibleOrganization[]; expires: number }
>();

// In-memory set of rejected identifiers: `${toolkit}:${accountId}:${paramName}:${identifier}`
const rejectedIdentifiers = new Set<string>();

// Test hook registry for accessible organizations (allows verification without network)
const mockAccessibleOrgsRegistry = new Map<string, AccessibleOrganization[]>();

export function registerMockAccessibleOrganizations(
  accountId: string,
  orgs: AccessibleOrganization[],
) {
  mockAccessibleOrgsRegistry.set(accountId, orgs);
}

export function clearMockAccessibleOrganizations(accountId?: string) {
  if (accountId) mockAccessibleOrgsRegistry.delete(accountId);
  else mockAccessibleOrgsRegistry.clear();
}

/** Check if an identifier was rejected by the provider for a given account. */
export function isIdentifierRejected(
  toolkit: string,
  accountId: string,
  paramName: string,
  identifier: unknown,
): boolean {
  if (!identifier) return false;
  const key = `${toolkit.toLowerCase()}:${accountId}:${paramName.toLowerCase()}:${String(identifier).trim()}`;
  return rejectedIdentifiers.has(key);
}

/** Record that an identifier was rejected by the provider. */
export function recordIdentifierRejection(
  toolkit: string,
  accountId: string,
  paramName: string,
  identifier: unknown,
  error?: unknown,
  resultData?: unknown,
) {
  if (!identifier) return;
  const val = String(identifier).trim();
  const key = `${toolkit.toLowerCase()}:${accountId}:${paramName.toLowerCase()}:${val}`;
  rejectedIdentifiers.add(key);

  // Invalidate any cached accessible orgs or bindings for this account immediately
  accessibleOrgsCache.delete(accountId);
}

/** Clear rejected identifiers for an account. */
export function clearIdentifierRejectionsForAccount(
  toolkit: string,
  accountId: string,
) {
  const prefix = `${toolkit.toLowerCase()}:${accountId}:`;
  for (const key of rejectedIdentifiers) {
    if (key.startsWith(prefix)) rejectedIdentifiers.delete(key);
  }
  accessibleOrgsCache.delete(accountId);
}

/**
 * Detect provider errors indicating a rejected organization.
 * E.g. Zoho Books code 6041 ("This user is not associated with the organization"),
 * or invalid organization / realm / company errors.
 */
export function isOrganizationRejectionError(
  error: unknown,
  resultData?: unknown,
): boolean {
  const parts: string[] = [];
  if (error instanceof Error) parts.push(error.message);
  else if (error && typeof error === "object") parts.push(JSON.stringify(error));
  else if (typeof error === "string") parts.push(error);

  if (resultData && typeof resultData === "object") {
    parts.push(JSON.stringify(resultData));
  }

  const text = parts.join(" ");
  return (
    /\b6041\b/.test(text) ||
    /not associated with.*organization/i.test(text) ||
    /user.*not associated.*organization/i.test(text) ||
    /invalid.*organization(?:_id)?/i.test(text) ||
    /organization.*(?:not found|does not exist|invalid)/i.test(text) ||
    /you do not have access to this organization/i.test(text) ||
    /invalid.*realm(?:id)?/i.test(text) ||
    /company.*not found/i.test(text)
  );
}

/**
 * Extract rejected organization ID from args or error payload.
 */
export function extractRejectedOrganizationId(
  args: Record<string, unknown>,
  error?: unknown,
  resultData?: unknown,
): string | null {
  if (args.organization_id) return String(args.organization_id);
  if (args.organizationId) return String(args.organizationId);
  if (args.org_id) return String(args.org_id);
  if (args.realmId) return String(args.realmId);
  if (args.company_id) return String(args.company_id);

  const text = [
    error instanceof Error ? error.message : String(error || ""),
    typeof resultData === "object" && resultData !== null
      ? JSON.stringify(resultData)
      : "",
  ].join(" ");

  const match = text.match(/\b(?:organization|org|realm)[\s_:]+(\d{6,20})\b/i);
  return match ? match[1] : null;
}

/**
 * Retrieve accessible organizations for Zoho Books through the authorized connection using GET /organizations.
 * 1. Checks memory cache
 * 2. Checks test registry
 * 3. Inspects connected account params/state/data
 * 4. Executes GET /organizations via Composio's tool execution
 */
export async function retrieveZohoAccessibleOrganizations(
  accountId: string,
  viewer: Pick<Viewer, "id" | "orgId">,
  signal?: AbortSignal,
): Promise<AccessibleOrganization[]> {
  // Check memory cache
  const cached = accessibleOrgsCache.get(accountId);
  if (cached && cached.expires > Date.now()) {
    return cached.orgs;
  }

  // Check test registry
  if (mockAccessibleOrgsRegistry.has(accountId)) {
    const orgs = mockAccessibleOrgsRegistry.get(accountId)!;
    accessibleOrgsCache.set(accountId, {
      orgs,
      expires: Date.now() + 5 * 60 * 1000,
    });
    return orgs;
  }

  const foundOrgs: AccessibleOrganization[] = [];

  // 1. Inspect connected account state/data
  try {
    const composio = getComposio();
    const account = await composio.connectedAccounts.get(accountId);
    if (account) {
      const data = (account.data || {}) as Record<string, unknown>;
      const params = (account.params || {}) as Record<string, unknown>;
      const state = (account.state || {}) as Record<string, unknown>;

      const orgIdFromAccount =
        state.organization_id ||
        params.organization_id ||
        data.organization_id ||
        state.org_id ||
        params.org_id;

      if (orgIdFromAccount) {
        foundOrgs.push({
          organization_id: String(orgIdFromAccount),
          name: typeof state.organization_name === "string" ? state.organization_name : undefined,
          is_default_org: true,
        });
      }

      if (Array.isArray(data.organizations)) {
        for (const item of data.organizations) {
          if (item && typeof item === "object" && (item.organization_id || item.id)) {
            const orgId = String(item.organization_id || item.id);
            if (!foundOrgs.some((o) => o.organization_id === orgId)) {
              foundOrgs.push({
                organization_id: orgId,
                name: typeof item.name === "string" ? item.name : undefined,
                is_default_org: item.is_default_org === true,
                user_role: typeof item.user_role === "string" ? item.user_role : undefined,
                raw: item as Record<string, unknown>,
              });
            }
          }
        }
      }
    }
  } catch {
    // If account inspection fails, continue to tool execution
  }

  // 2. If organizations not found in account state, call GET /organizations via Composio tool
  if (foundOrgs.length === 0) {
    try {
      const composio = getComposio();
      // Try known Composio tool slugs that map to Zoho Books GET /organizations
      const candidateTools = [
        "ZOHO_BOOKS_GET_ORGANIZATIONS",
        "ZOHO_BOOKS_LIST_ORGANIZATIONS",
        "ZOHO_BOOKS_ORGANIZATIONS_GET",
        "ZOHO_BOOKS_GET_ALL_ORGANIZATIONS",
      ];

      for (const toolSlug of candidateTools) {
        try {
          const res = await composio
            .getClient()
            .withOptions({ maxRetries: 0 })
            .tools.execute(
              toolSlug,
              {
                user_id: composioUserId(viewer),
                connected_account_id: accountId,
                arguments: {},
              },
              { signal },
            );

          const payload = (res.data || res) as Record<string, unknown>;
          const orgList = Array.isArray(payload.organizations)
            ? payload.organizations
            : Array.isArray(payload.data)
              ? payload.data
              : Array.isArray(payload.items)
                ? payload.items
                : null;

          if (orgList) {
            for (const item of orgList) {
              if (item && typeof item === "object" && (item.organization_id || item.id)) {
                const orgId = String(item.organization_id || item.id);
                if (!foundOrgs.some((o) => o.organization_id === orgId)) {
                  foundOrgs.push({
                    organization_id: orgId,
                    name: typeof item.name === "string" ? item.name : undefined,
                    is_default_org: item.is_default_org === true,
                    user_role: typeof item.user_role === "string" ? item.user_role : undefined,
                    raw: item as Record<string, unknown>,
                  });
                }
              }
            }
            if (foundOrgs.length > 0) break;
          }
        } catch {
          // Try next candidate tool
        }
      }
    } catch {
      // Ignore tool discovery failure
    }
  }

  if (foundOrgs.length > 0) {
    accessibleOrgsCache.set(accountId, {
      orgs: foundOrgs,
      expires: Date.now() + 5 * 60 * 1000,
    });
  }

  return foundOrgs;
}

/**
 * Universal Toolkit Identifier Handler
 */
export interface ToolkitIdentifierHandler {
  matches(toolkit: string, toolSlug: string): boolean;
  accountScopedParamNames: string[];
  customerParamNames: string[];
  retrieveAccessibleOrganizations(
    accountId: string,
    viewer: Pick<Viewer, "id" | "orgId">,
    signal?: AbortSignal,
  ): Promise<AccessibleOrganization[]>;
  isOrganizationRejectionError(error: unknown, resultData?: unknown): boolean;
}

const ZOHO_BOOKS_HANDLER: ToolkitIdentifierHandler = {
  matches: (toolkit, toolSlug) =>
    /zoho.*books/i.test(toolkit) || /^ZOHO_BOOKS_/i.test(toolSlug),
  accountScopedParamNames: ["organization_id", "organizationId", "org_id"],
  customerParamNames: ["search_text", "customer_name", "customer_id", "contact_id"],
  retrieveAccessibleOrganizations: retrieveZohoAccessibleOrganizations,
  isOrganizationRejectionError,
};

const GENERIC_HANDLER: ToolkitIdentifierHandler = {
  matches: () => true,
  accountScopedParamNames: Array.from(ACCOUNT_SCOPED_PARAM_NAMES),
  customerParamNames: Array.from(CUSTOMER_PARAM_NAMES),
  retrieveAccessibleOrganizations: async (accountId) => {
    if (mockAccessibleOrgsRegistry.has(accountId)) {
      return mockAccessibleOrgsRegistry.get(accountId)!;
    }
    try {
      const account = await getComposio().connectedAccounts.get(accountId);
      const data = (account.data || {}) as Record<string, unknown>;
      const params = (account.params || {}) as Record<string, unknown>;
      const state = (account.state || {}) as Record<string, unknown>;

      const id =
        state.organization_id ||
        params.organization_id ||
        state.realmId ||
        params.realmId ||
        state.company_id ||
        params.company_id;

      if (id) {
        return [{ organization_id: String(id), is_default_org: true }];
      }
    } catch {
      // Return empty if generic lookup fails
    }
    return [];
  },
  isOrganizationRejectionError,
};

const HANDLERS: ToolkitIdentifierHandler[] = [ZOHO_BOOKS_HANDLER, GENERIC_HANDLER];

export function getHandlerForTool(toolkit: string, toolSlug: string): ToolkitIdentifierHandler {
  return HANDLERS.find((h) => h.matches(toolkit, toolSlug)) || GENERIC_HANDLER;
}

/**
 * Core Resolver: Resolves, verifies, sanitizes, and binds account-scoped identifiers at the dispatcher.
 *
 * Enforces:
 * 1. Checks if proposed identifier was previously rejected by provider -> Blocks reuse.
 * 2. Retrieves accessible organizations via authorized connection GET /organizations.
 * 3. Verifies that the organization belongs to the connected account before binding.
 * 4. Does NOT accept model-generated organization IDs as authoritative.
 * 5. Automatically injects verified organization_id into tool calls.
 * 6. Keeps tenant and customer identifiers strictly distinct:
 *    Never copies organization IDs into customer search fields (e.g. search_text).
 * 7. Records detailed diagnostics for invalid supplied IDs and verified corrections.
 */
export async function resolveAndBindAccountIdentifiers(options: {
  verifiedOrganizations?: AccessibleOrganization[];
  toolkit: string;
  toolSlug: string;
  accountId: string;
  viewer: Pick<Viewer, "id" | "orgId">;
  args: Record<string, unknown>;
  toolInputParameters?: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<ResolvedIdentifiersResult> {
  const { toolkit, toolSlug, accountId, viewer, signal, toolInputParameters } = options;
  const args = { ...options.args };
  let mutated = false;
  const injected: Record<string, string> = {};
  const sanitized: Record<string, { original: unknown; reason: string }> = {};
  const invalidIdsSupplied: Array<{
    param: string;
    value: unknown;
    reason: string;
    source: string;
  }> = [];
  let verifiedCorrection: string | undefined;

  const handler = getHandlerForTool(toolkit, toolSlug);

  // Determine which account-scoped parameters apply to this tool schema
  const schemaProps = (toolInputParameters?.properties || {}) as Record<string, unknown>;
  const relevantParamNames = handler.accountScopedParamNames.filter((param) => {
    if (Object.keys(schemaProps).length > 0) {
      return Object.hasOwn(schemaProps, param);
    }
    return true;
  });

  // 1. Check for previously rejected identifiers in arguments
  for (const param of relevantParamNames) {
    if (args[param] !== undefined && args[param] !== null) {
      const candidateVal = String(args[param]).trim();
      if (isIdentifierRejected(toolkit, accountId, param, candidateVal)) {
        throw new Error(
          `Identifier "${candidateVal}" was previously rejected by ${toolkit} (not associated with the authorized account). It will not be reused. Re-verifying accessible organizations.`,
        );
      }
    }
  }

  // 2. Retrieve accessible organizations through authorized connection (e.g. GET /organizations)
  let accessibleOrgs: AccessibleOrganization[] = [];
  try {
    accessibleOrgs = options.verifiedOrganizations ?? await handler.retrieveAccessibleOrganizations(accountId, viewer, signal);
  } catch {
    // If retrieval fails, proceed with available validation
  }

  const accessibleIds = accessibleOrgs.map((o) => String(o.organization_id).trim());

  // 3. Verify and bind account-scoped identifiers
  for (const param of relevantParamNames) {
    const modelSuppliedVal = args[param] !== undefined && args[param] !== null
      ? String(args[param]).trim()
      : undefined;

    let verifiedId: string | undefined;

    if (accessibleIds.length > 0) {
      // Find default org or single org
      const defaultOrg = accessibleOrgs.find((o) => o.is_default_org) || accessibleOrgs[0];

      if (modelSuppliedVal) {
        if (accessibleIds.includes(modelSuppliedVal)) {
          // Model value matches an authorized organization for this connection!
          verifiedId = modelSuppliedVal;
        } else {
          // Model supplied an invented / hallucinated / schema example ID (e.g. 600055000000123456)
          // Model-generated IDs are NEVER authoritative.
          invalidIdsSupplied.push({
            param,
            value: modelSuppliedVal,
            reason: `Supplied ${param} does not belong to authorized organizations for this connection: [${accessibleIds.join(", ")}].`,
            source: "model_argument_or_schema_example",
          });

          // Bind verified organization from authorized connection
          verifiedId = defaultOrg.organization_id;
          verifiedCorrection = `Replaced invalid/hallucinated ${param} "${modelSuppliedVal}" with verified organization "${verifiedId}" belonging to connected account.`;
        }
      } else {
        // Model omitted the parameter: automatically inject verified organization ID
        verifiedId = defaultOrg.organization_id;
        verifiedCorrection = `Automatically injected verified organization "${verifiedId}" into ${param}.`;
      }
    } else if (modelSuppliedVal) {
      // No accessible org list retrieved, but model supplied a value
      // Check if it looks like an invented/example pattern (e.g. 600055000000123456)
      if (/^600055000000123456$|^123456789$|^000000000$/.test(modelSuppliedVal)) {
        invalidIdsSupplied.push({
          param,
          value: modelSuppliedVal,
          reason: `Supplied ${param} is a known dummy/example value from API documentation.`,
          source: "schema_example_hallucination",
        });
        delete args[param];
        mutated = true;
      }
    }

    if (verifiedId) {
      if (args[param] !== verifiedId) {
        args[param] = verifiedId;
        mutated = true;
      }
      injected[param] = verifiedId;
    }
  }

  // 4. Semantic separation: NEVER copy organization IDs into customer search fields
  // In the incident, 935464566 was the org ID, but model put it in search_text.
  const activeOrgId =
    (args.organization_id ? String(args.organization_id).trim() : null) ||
    (injected.organization_id ? String(injected.organization_id).trim() : null) ||
    accessibleIds[0];

  if (activeOrgId) {
    for (const customerParam of handler.customerParamNames) {
      const customerVal = args[customerParam];
      if (customerVal !== undefined && customerVal !== null) {
        const strVal = String(customerVal).trim();
        // Check if customer field equals the organization ID or any known org ID
        if (strVal === activeOrgId || accessibleIds.includes(strVal)) {
          sanitized[customerParam] = {
            original: customerVal,
            reason: `Tenant organization ID "${strVal}" was erroneously copied into customer search field "${customerParam}". Cleared to prevent invalid customer lookup.`,
          };
          delete args[customerParam];
          mutated = true;
        }
      }
    }
  }

  const diagnostic: ResolutionDiagnostic | undefined =
    invalidIdsSupplied.length > 0 ||
    Object.keys(sanitized).length > 0 ||
    verifiedCorrection
      ? {
        ...(invalidIdsSupplied.length > 0 ? { invalidIdsSupplied } : {}),
        ...(Object.keys(sanitized).length > 0 ? { sanitizedFields: sanitized } : {}),
        ...(verifiedCorrection ? { verifiedCorrection } : {}),
      }
      : undefined;

  return {
    args,
    mutated,
    injected,
    sanitized,
    ...(diagnostic ? { diagnostic } : {}),
  };
}

/**
 * Sanitize tool schema examples before presenting to the LLM (in get_app_tool_schema).
 * Strips dummy examples and defaults (e.g. "600055000000123456") from account-scoped tenant properties,
 * and adds an explicit instruction that the ID is automatically resolved server-side.
 */
export function sanitizeToolSchemaForLLM(
  toolkit: string,
  schema: unknown,
): Record<string, unknown> {
  if (!schema || typeof schema !== "object") return {};
  const cloned = structuredClone(schema) as Record<string, unknown>;
  const props = (cloned.properties || {}) as Record<string, unknown>;

  for (const [propName, propDef] of Object.entries(props)) {
    if (propDef && typeof propDef === "object" && ACCOUNT_SCOPED_PARAM_NAMES.has(propName)) {
      const def = propDef as Record<string, unknown>;
      // Remove misleading dummy examples and defaults
      delete def.example;
      delete def.examples;
      delete def.default;

      def.description =
        "Account-scoped provider identifier. Resolved automatically by the system from your authorized account connection; do not guess, copy schema examples, or place in customer search fields.";
    }
  }

  return cloned;
}
