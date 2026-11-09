import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { AppError } from "./security";

type Source =
  "authentication" | "database" | "stripe" | "sqlite" | "application";
type Context = { requestId: string; startedAt: number; edgeRequestId?: string };
type Detail = {
  stage?: string;
  operation?: string;
  source: Source;
  exceptionName: string;
  code?: string;
  message: string;
};
const context = new AsyncLocalStorage<Context>();
const details = new WeakMap<object, Detail>();
const privatePrefix =
  /^(?:(?:sk|rk|pk)_(?:live|test)_|whsec_|cus_|sub_|cs_|pi_|in_|price_|acct_|eyJ)/;

function safeCode(value: unknown): string | undefined {
  if (typeof value !== "string" || privatePrefix.test(value)) return undefined;
  return /^(?:[A-Z0-9]{5}|PGRST\d{3}|SQLITE_[A-Z_]+|ERR_SQLITE_ERROR|UND_ERR_[A-Z_]+|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|[a-z][a-z0-9_]{0,63})$/.test(
    value,
  )
    ? value
    : undefined;
}
function describe(error: unknown, source: Source): Detail {
  const value = error as {
    name?: unknown;
    code?: unknown;
    cause?: { code?: unknown };
  } | null;
  if (error instanceof Stripe.errors.StripeError) source = "stripe";
  else if (source === "stripe" && error instanceof AppError)
    source = "application";
  const name =
    error instanceof Stripe.errors.StripeError ? error.type : value?.name;
  const exceptionName =
    typeof name === "string" &&
    /^(?:Error|TypeError|RangeError|SyntaxError|AggregateError|AbortError|TimeoutError|ZodError|PostgrestError|Auth[A-Za-z]*Error|Stripe[A-Za-z]*Error)$/.test(
      name,
    )
      ? name
      : source === "database"
        ? "PostgrestError"
        : "UnknownError";
  const code = safeCode(value?.code) || safeCode(value?.cause?.code);
  // Fixed descriptions are intentional. Regex-redacting arbitrary provider/SQL
  // messages cannot guarantee that credentials, SQL values or PII are removed.
  const databaseMessages: Record<string, string> = {
    "42703": "Database query referenced a missing column.",
    "42P01": "Database query referenced a missing relation.",
    "42501": "Database permission was denied.",
    "42883": "Database routine does not exist.",
    "22P02": "Database value could not be converted.",
    "23505": "Database uniqueness constraint failed.",
    PGRST202: "Database routine was not found in the API schema cache.",
    PGRST204: "Database column was not found in the API schema cache.",
    P0001: "Database routine rejected the operation.",
  };
  const message =
    source === "database"
      ? databaseMessages[code || ""] || "Database operation failed."
      : source === "stripe"
        ? "Stripe API request failed."
        : source === "authentication"
          ? "Authentication or organization verification failed."
          : source === "sqlite"
            ? "Local workspace mirror operation failed."
            : exceptionName === "TypeError"
              ? "Unexpected value type in billing operation."
              : exceptionName === "RangeError"
                ? "Invalid range or timestamp in billing operation."
                : "Billing operation failed.";
  return { source, exceptionName, code, message };
}

export function billingQueryError(
  message: string,
  error: unknown,
  source: Source = "database",
) {
  const result = new AppError(message, 503);
  details.set(result, describe(error, source));
  return result;
}
export function createBillingTrace(request: Request): Context {
  const edge = request.headers.get("x-railway-request-id");
  return {
    requestId: randomUUID(),
    startedAt: Date.now(),
    edgeRequestId:
      edge && /^[A-Za-z0-9_-]{12,64}$/.test(edge) && !privatePrefix.test(edge)
        ? edge
        : undefined,
  };
}
export function withBillingTrace<T>(
  trace: Context,
  operation: () => Promise<T>,
) {
  return context.run(trace, operation);
}
export async function billingStage<T>(
  stage: string,
  operation: () => Promise<T> | T,
  options: { source?: Source; operation?: string } = {},
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error !== null && typeof error === "object") {
      const detail =
        details.get(error) || describe(error, options.source || "application");
      if (!detail.stage) {
        detail.stage = stage;
        detail.operation = options.operation;
      }
      details.set(error, detail);
    }
    throw error;
  }
}
export function logBillingFailure(
  trace: Context,
  error: unknown,
  status: number,
) {
  const detail =
    error !== null && typeof error === "object"
      ? details.get(error)
      : undefined;
  console.error(
    JSON.stringify({
      event: "billing_request_failed",
      requestId: trace.requestId,
      edgeRequestId: trace.edgeRequestId,
      status,
      elapsedMs: Date.now() - trace.startedAt,
      stage: detail?.stage || "billing_request",
      ...(detail || describe(error, "application")),
    }),
  );
}
export function logBillingSuccess() {
  const trace = context.getStore();
  if (trace)
    console.info(
      JSON.stringify({
        event: "billing_request_succeeded",
        requestId: trace.requestId,
        edgeRequestId: trace.edgeRequestId,
        status: 200,
        elapsedMs: Date.now() - trace.startedAt,
      }),
    );
}
