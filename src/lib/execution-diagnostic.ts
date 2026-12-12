import { createHash } from "node:crypto";
import { stableToolKey } from "./chat-tool-cache";
export type ExecutionDiagnostic = {
  kind:
    | "schema_changed"
    | "invalid_arguments"
    | "reconnection"
    | "permission"
    | "rate_limit"
    | "temporary"
    | "unsupported"
    | "missing_information"
    | "incomplete_evidence"
    | "unknown";
  message: string;
  fingerprint: string;
  retryable: boolean;
  retryAfterMs: number;
};
export function redactDiagnostic(value: string) {
  return value
    .replace(
      /"(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|password|authorization|secret)"\s*:\s*"(?:[^"\\]|\\.)*"/gi,
      '"$1":"[redacted]"',
    )
    .replace(/Bearer\s+[^\s",;}]+/gi, "Bearer [redacted]")
    .replace(
      /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|authorization|secret|password)\s*[=:]\s*)[^\s,;}]+/gi,
      "$1[redacted]",
    );
}
/** Inspect error envelopes only. Never serialize arbitrary provider records or credentials. */
export function executionDiagnostic(
  error: unknown,
  operation?: {
    tool?: string;
    accountId?: string;
    args?: unknown;
    schemaFingerprint?: string;
    version?: string;
  },
  now = Date.now(),
): ExecutionDiagnostic {
  const parts: string[] = [];
  const statuses: number[] = [];
  const delays: number[] = [];
  const seen = new Set<object>();
  const headerDelay = (value: unknown) => {
    if (typeof value !== "string" && typeof value !== "number") return;
    const seconds = Number(value);
    const ms = Number.isFinite(seconds)
      ? seconds * 1000
      : Date.parse(String(value)) - now;
    if (Number.isFinite(ms) && ms >= 0) delays.push(ms);
  };
  const inspect = (value: unknown, depth = 0) => {
    if (depth > 7 || value == null) return;
    if (typeof value === "string") {
      if (value.trim()) parts.push(value);
      return;
    }
    if (typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.slice(0, 8).forEach((v) => inspect(v, depth + 1));
      return;
    }
    const e = value as Record<string, unknown>;
    for (const key of ["status", "statusCode", "status_code", "code"]) {
      const status = Number(e[key]);
      if (Number.isInteger(status) && status >= 400 && status <= 599)
        statuses.push(status);
    }
    if (
      typeof e.retryAfterMs === "number" &&
      Number.isFinite(e.retryAfterMs) &&
      e.retryAfterMs >= 0
    )
      delays.push(e.retryAfterMs);
    if (
      typeof e.retryDelay === "string" &&
      /^\d+(?:\.\d+)?s$/.test(e.retryDelay)
    )
      delays.push(parseFloat(e.retryDelay) * 1000);
    const headers = e.headers;
    if (headers && typeof headers === "object") {
      if ("get" in headers && typeof headers.get === "function")
        headerDelay(headers.get("retry-after"));
      else
        for (const [key, value] of Object.entries(headers))
          if (key.toLowerCase() === "retry-after") headerDelay(value);
    }
    for (const key of [
      "message",
      "error",
      "errors",
      "error_message",
      "error_description",
      "details",
      "reason",
      "response",
      "data",
      "cause",
    ]) {
      if (key === "data" && depth > 3) continue;
      inspect(e[key], depth + 1);
    }
  };
  inspect(error);
  const message = redactDiagnostic(
    [...new Set(parts)].join(" | ") ||
      "The provider operation could not be verified.",
  ).slice(0, 1500);
  const has = (status: number) => statuses.includes(status);
  const kind: ExecutionDiagnostic["kind"] =
    has(401) ||
    /expired.{0,25}(credential|connection|token)|invalid[_ .-]?grant|invalid.{0,10}(token|credential)|reconnect|unauthorized/i.test(
      message,
    )
      ? "reconnection"
      : has(429) ||
          /rate.?limit|too many requests|quota.exceeded|resource.exhausted/i.test(
            message,
          )
        ? "rate_limit"
        : has(403) ||
            /permission.denied|insufficient.{0,20}(scope|permission)|forbidden/i.test(
              message,
            )
          ? "permission"
          : /schema.{0,24}(?:changed|obsolete)|tool version changed/i.test(
                message,
              )
            ? "schema_changed"
            : has(400) ||
                has(422) ||
                /invalid app inputs|invalid.{0,15}(parameter|argument)|schema validation|schema.*changed|unsupported (field|parameter)|malformed JSON/i.test(
                  message,
                )
              ? "invalid_arguments"
              : /do not establish completion|no verified|incomplete|missing.{0,20}evidence|no successful cell|truncated|pagination/i.test(
                    message,
                  )
                ? "incomplete_evidence"
                : has(404) ||
                    /resource.not.found|missing.{0,15}(resource|identifier|information)/i.test(
                      message,
                    )
                  ? "missing_information"
                  : has(405) ||
                      has(501) ||
                      /unsupported|not implemented|no executable tools|selected operation is not available/i.test(
                        message,
                      )
                    ? "unsupported"
                    : statuses.some((s) => s >= 500) ||
                        /timeout|timed out|aborted|temporar|unavailable|ECONNRESET|ECONNREFUSED/i.test(
                          message,
                        )
                      ? "temporary"
                      : "unknown";
  return {
    kind,
    message,
    fingerprint: createHash("sha256")
      .update(
        stableToolKey([
          operation?.tool,
          operation?.accountId,
          operation?.version,
          operation?.args,
          operation?.schemaFingerprint,
          kind,
          message.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "[request]"),
        ]),
      )
      .digest("hex"),
    retryable: kind === "temporary" || kind === "rate_limit",
    retryAfterMs: delays.length
      ? Math.max(...delays)
      : kind === "rate_limit"
        ? 30000
        : 0,
  };
}
