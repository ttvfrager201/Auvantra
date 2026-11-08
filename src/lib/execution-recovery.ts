import type { ExecutionDiagnostic } from "./execution-diagnostic";
export type RecoveryDecision = {
  kind: "uncertain" | "stop" | "repair" | "retry";
  delayMs: number;
  reason: string;
};
/** One policy for safe retries. A different argument order is not a different operation. */
export function recoveryDecision(input: {
  diagnostic: ExecutionDiagnostic;
  dispatched: boolean;
  write: boolean;
  consecutiveFailures: number;
  matchingFailures: number;
}): RecoveryDecision {
  const { diagnostic: d } = input;
  const result = (
    kind: RecoveryDecision["kind"],
    reason: string,
    delayMs = 0,
  ) => ({ kind, reason, delayMs });
  if (input.dispatched && input.write)
    return result(
      "uncertain",
      "The external action outcome is unconfirmed. It will not be repeated automatically.",
    );
  if (d.kind === "reconnection")
    return result(
      "stop",
      "Reconnect the affected account to continue. Saved progress is retained.",
    );
  if (d.kind === "permission")
    return result(
      "stop",
      "The connected account does not permit this action. Review its access before continuing.",
    );
  if (input.consecutiveFailures >= 4)
    return result(
      "stop",
      "Recovery attempt budget reached. Review the saved errors and completed results.",
    );
  if (d.retryable) {
    if (input.matchingFailures >= 2)
      return result(
        "stop",
        "This operation still fails after bounded safe retries. Saved progress is retained.",
      );
    if (d.retryAfterMs > 86400000)
      return result(
        "stop",
        "The provider requires a long pause. Resume after its restriction has expired.",
      );
    return result(
      "retry",
      "Retry this read after the provider delay; preserve its exact arguments.",
      Math.max(d.retryAfterMs, 15000 * 2 ** input.matchingFailures),
    );
  }
  if (input.matchingFailures >= 1)
    return result(
      "stop",
      "The same operation failed again. A different authorized capability, source or valid arguments are required.",
    );
  return result(
    "repair",
    "Inspect the exact failure and current schema, obtain missing source evidence or choose another authorized capability. Do not repeat identical invalid arguments.",
  );
}
