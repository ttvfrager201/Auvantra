import type { ExecutionDiagnostic } from "./execution-diagnostic";
import type { SavedObservation } from "./workflows/receipts";
export type RecoveryHint = {
  fromTool: string;
  accountId: string;
  kind: ExecutionDiagnostic["kind"];
  strategy:
    | "alternative_tool"
    | "schema_arguments"
    | "narrow_or_page"
    | "retry_read"
    | "retrieve_source";
};
export function recoveryHints(
  history: (SavedObservation & { status?: string; error?: string })[],
): RecoveryHint[] {
  const lastSuccess = history.reduce(
    (position, s) =>
      s.status === "completed" || s.output?.successful === true
        ? Math.max(position, s.position ?? -1)
        : position,
    -1,
  );
  return history
    .filter(
      (s) =>
        s.status === "failed" &&
        (s.position === undefined || s.position > lastSuccess),
    )
    .slice(-5)
    .flatMap((s) => {
      const d = (s.output as { diagnostic?: ExecutionDiagnostic } | undefined)
        ?.diagnostic;
      if (!d || ["permission", "reconnection", "unknown"].includes(d.kind))
        return [];
      return [
        {
          fromTool: s.action?.tool || "OBJECTIVE_VERIFICATION",
          accountId: s.action?.accountId || "*",
          kind: d.kind,
          strategy: d.retryable
            ? "retry_read"
            : d.kind === "invalid_arguments" || d.kind === "schema_changed"
              ? "schema_arguments"
              : d.kind === "incomplete_evidence"
                ? "narrow_or_page"
                : d.kind === "missing_information"
                  ? "retrieve_source"
                  : "alternative_tool",
        } as RecoveryHint,
      ];
    });
}
