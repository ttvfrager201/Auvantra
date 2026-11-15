/** Only construct from server-fetched Composio catalog metadata, never model output. */
export type ToolCapability = {
  tool: string;
  integration: string;
  version: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: unknown;
  effect: "READ" | "WRITE" | "UNKNOWN";
  confidence: "provider_declared" | "unverified";
  provenance: { source: "composio_catalog"; signals: string[] };
  authorization: "current_workspace_account_and_employee_permissions";
  approval: "workspace_policy" | "required";
  requiredInputs: string[];
  filters: string[];
  paginationInputs: string[];
  retry: {
    safeRead: boolean;
    maxAttempts: number;
    idempotencyDeclared: boolean;
  };
};
export function toolCapability(raw: {
  slug: string;
  toolkit?: { slug: string };
  version?: string;
  description?: string;
  tags?: string[];
  inputParameters?: unknown;
  outputParameters?: unknown;
}): ToolCapability {
  const tags = raw.tags || [];
  const mutations = tags.filter((t) =>
    ["createHint", "updateHint", "destructiveHint"].includes(t),
  );
  const read = tags.includes("readOnlyHint");
  const schema =
    raw.inputParameters &&
    typeof raw.inputParameters === "object" &&
    !Array.isArray(raw.inputParameters)
      ? (raw.inputParameters as Record<string, unknown>)
      : {};
  // Contradictory hints never authorize a safe read. Names/descriptions are not authority.
  const effect =
    read && !mutations.length && raw.version && Object.keys(schema).length
      ? "READ"
      : mutations.length && !read
        ? "WRITE"
        : "UNKNOWN";
  const fields = Object.keys(
    (schema.properties || {}) as Record<string, unknown>,
  );
  return {
    tool: raw.slug,
    integration: raw.toolkit?.slug || "",
    version: raw.version || "",
    description: raw.description || "",
    inputSchema: schema,
    outputSchema: raw.outputParameters,
    effect,
    confidence: effect === "UNKNOWN" ? "unverified" : "provider_declared",
    provenance: {
      source: "composio_catalog",
      signals: tags.filter((t) =>
        [
          "readOnlyHint",
          "createHint",
          "updateHint",
          "destructiveHint",
          "idempotentHint",
        ].includes(t),
      ),
    },
    authorization: "current_workspace_account_and_employee_permissions",
    approval: effect === "READ" ? "workspace_policy" : "required",
    requiredInputs: Array.isArray(schema.required)
      ? schema.required.filter((x): x is string => typeof x === "string")
      : [],
    filters: fields.filter((k) =>
      /filter|query|search|sort|order|date|before|after/i.test(k),
    ),
    paginationInputs: fields.filter((k) => /cursor|page|offset|limit/i.test(k)),
    retry: {
      safeRead: effect === "READ",
      maxAttempts: effect === "READ" ? 3 : 1,
      idempotencyDeclared: tags.includes("idempotentHint"),
    },
  };
}
