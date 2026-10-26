import type { Failure } from "./scheduler";
export function classifyGeminiFailure(error: unknown): Failure {
  const item =
    error && typeof error === "object"
      ? (error as {
          status?: number;
          message?: string;
          headers?: Headers | Record<string, string>;
          response?: { headers?: Headers };
        })
      : {};
  // Inspect provider quota metadata locally; never persist the raw error or key-bearing URLs.
  let details: unknown;
  try {
    details = JSON.parse(item.message || "{}");
  } catch {
    details = { message: item.message || "" };
  }
  const text = JSON.stringify(details);
  const retryMatch = /"retryDelay"\s*:\s*"([\d.]+)s"|retry in ([\d.]+)s/i.exec(
    text,
  );
  let retryMs = retryMatch ? Number(retryMatch[1] || retryMatch[2]) * 1000 : 0;
  const headers = item.headers || item.response?.headers;
  const header =
    headers instanceof Headers
      ? headers.get("retry-after")
      : headers?.["retry-after"] || headers?.["Retry-After"];
  if (header) {
    const seconds = Number(header);
    retryMs = Math.max(
      retryMs,
      Number.isFinite(seconds)
        ? seconds * 1000
        : Math.max(0, Date.parse(header) - Date.now()),
    );
  }
  return {
    status:
      item.status === 400 && /API_KEY_INVALID|API key not valid/i.test(text)
        ? 401
        : item.status,
    daily:
      item.status === 429 &&
      /per.?day|requestsperday|daily|\brpd\b/i.test(text),
    zero:
      item.status === 429 &&
      /limit["\s:]+0\b|quotaValue"\s*:\s*"?0\b/i.test(text),
    retryMs: Number.isFinite(retryMs) ? Math.max(0, retryMs) : 0,
  };
}
