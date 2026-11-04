import { createHash } from "node:crypto";
import { stableToolKey } from "./chat-tool-cache";
export type ExecutionDiagnostic = {
  kind:
    | "invalid_arguments"
    | "reconnection"
    | "rate_limit"
    | "temporary"
    | "unsupported"
    | "incomplete_evidence"
    | "unknown";
  message: string;
  fingerprint: string;
  retryable: boolean;
  retryAfterMs: number;
};
export function executionDiagnostic(
  error: unknown,
  operation?: {
    tool?: string;
    accountId?: string;
    args?: unknown;
    schemaFingerprint?: string;
  },
): ExecutionDiagnostic {
  const e = error as {
    status?: number;
    statusCode?: number;
    message?: string;
    retryAfterMs?: number;
    error?: unknown;
  } | null;
  const status = e?.status || e?.statusCode;
  const raw =
    typeof error === "string"
      ? error
      : typeof e?.message === "string"
        ? e.message
        : "The provider operation could not be verified.";
  const message = raw
    .replace(
      /"(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|password|authorization|secret)"\s*:\s*"(?:[^"\\]|\\.)*"/gi,
      '"$1":"[redacted]"',
    )
    .replace(/Bearer\s+\S+/gi, "[redacted]")
    .replace(
      /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password)\s*[=:]\s*)[^\s,;}]+/gi,
      "$1[redacted]",
    )
    .slice(0, 1500);
  const kind =
    status === 401 ||
    /expired.{0,25}(credential|connection|token)|invalid.{0,10}(token|credential)|reconnect|unauthorized/i.test(
      message,
    )
      ? "reconnection"
      : status === 429 || /rate.?limit|too many requests/i.test(message)
        ? "rate_limit"
        : status === 400 ||
            status === 422 ||
            /invalid app inputs|invalid.{0,15}(parameter|argument)|schema validation|unsupported (field|parameter)/i.test(
              message,
            )
          ? "invalid_arguments"
          : /do not establish completion|no verified|incomplete|missing.{0,20}evidence|no successful cell/i.test(
                message,
              )
            ? "incomplete_evidence"
            : status === 404 ||
                /unsupported|not implemented|no executable tools/i.test(message)
              ? "unsupported"
              : (status && status >= 500) ||
                  /timeout|timed out|aborted|temporar|unavailable|ECONNRESET|ECONNREFUSED/i.test(
                    message,
                  )
                ? "temporary"
                : "unknown";
  // A canonical operation and error class, not property order or transient request IDs.
  const fingerprint = createHash("sha256")
    .update(
      stableToolKey([
        operation?.tool,
        operation?.accountId,
        operation?.args,
        operation?.schemaFingerprint,
        kind,
        message.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "[request]"),
      ]),
    )
    .digest("hex");
  return {
    kind,
    message,
    fingerprint,
    retryable: kind === "temporary" || kind === "rate_limit",
    retryAfterMs: Number.isFinite(e?.retryAfterMs)
      ? Math.min(300000, Math.max(0, e!.retryAfterMs!))
      : kind === "rate_limit"
        ? 30000
        : 0,
  };
}
