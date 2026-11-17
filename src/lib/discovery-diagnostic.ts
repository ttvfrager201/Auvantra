/** Sanitized diagnostics for tool discovery pipeline. Zero tokens, zero customer data. */
export type DiscoveryDiagnostic = {
  toolkit: string;
  catalogCandidates: number;
  filteredStages: {
    stage: string;
    removed: number;
    reason: string;
  }[];
  classification: {
    read: number;
    write: number;
    unknown: number;
  };
  authorizationDecision:
    | "authorized"
    | "blocked"
    | "read_only"
    | "no_active_account"
    | "expired_account";
  catalogTruncated: boolean;
  geminiVisibleCandidates: number;
};

export function logDiscoveryDiagnostic(diagnostic: DiscoveryDiagnostic) {
  const sanitized = {
    event: "tool_discovery_diagnostic",
    toolkit: diagnostic.toolkit,
    catalogCandidates: diagnostic.catalogCandidates,
    filteredStages: diagnostic.filteredStages,
    classification: diagnostic.classification,
    authorizationDecision: diagnostic.authorizationDecision,
    catalogTruncated: diagnostic.catalogTruncated,
    geminiVisibleCandidates: diagnostic.geminiVisibleCandidates,
    timestamp: new Date().toISOString(),
  };
  console.info("[DiscoveryDiagnostic]", JSON.stringify(sanitized));
}
