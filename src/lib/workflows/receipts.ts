/** Server-owned invocation identity. Provider payloads and model outputs cannot grant access. */
export type InvocationEvidence = {
  integration: string;
  accountId: string;
  action: string;
  version: string;
  write: boolean;
  logId?: string;
  checkedAt: string;
};
export type SavedObservation = {
  position?: number;
  action?: {
    toolkit?: string;
    tool?: string;
    accountId?: string;
    version?: string;
    write?: boolean;
    args?: Record<string, unknown>;
  };
  output?: {
    processing?: { operation: string; sourcePositions: number[] };
    diagnostic?: import("../execution-diagnostic").ExecutionDiagnostic;
    successful?: boolean;
    truncated?: boolean;
    data?: unknown;
    evidence?: InvocationEvidence;
    logId?: string;
    checkedAt?: string;
  };
};
/** Legacy receipts retain their persisted action identity; never use presentation as evidence. */
export function verifiedReads(
  observations: SavedObservation[],
  integration: string,
  accountId?: string,
) {
  return observations.filter(({ action, output }) => {
    if (
      action?.toolkit !== integration ||
      action.write !== false ||
      output?.successful !== true ||
      output.truncated
    )
      return false;
    if (accountId !== undefined && action.accountId !== accountId) return false;
    const evidence = output.evidence;
    return (
      !evidence ||
      (evidence.integration === action.toolkit &&
        evidence.accountId === action.accountId &&
        evidence.action === action.tool &&
        evidence.version === action.version &&
        evidence.write === false)
    );
  });
}
