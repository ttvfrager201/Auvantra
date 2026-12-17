import { AsyncLocalStorage } from "node:async_hooks";
export type RuntimeLog = {
  event: string;
  org?: string;
  run?: string;
  worker?: string;
  attempt?: number;
  stage?: string;
  operation?: string;
  channel?: string;
  ms?: number;
  ok?: boolean;
  code?: string;
  waiting?: number;
  idle?: number;
  total?: number;
};
const codes = new Set([
  "40001",
  "40P01",
  "55P03",
  "57014",
  "53300",
  "08006",
  "08003",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
]);
const reasons = new Map([
  ["Run lease lost", "lease_lost"],
  [
    "The estimated maximum charge exceeds the operation spending cap",
    "quote_exceeds_cap",
  ],
  ["No configured endpoint supports this request", "no_endpoint"],
  ["The request exceeds the model context limit", "model_context_limit"],
  ["The run has insufficient spending headroom", "run_headroom"],
  ["The workspace billing-period budget is exhausted", "org_headroom"],
  ["Insufficient available work credits for this reservation", "work_credits"],
]);
export function errorCode(error: unknown) {
  if (error instanceof Error && reasons.has(error.message))
    return reasons.get(error.message)!;
  const code =
    error && typeof error === "object" && "code" in error
      ? String(error.code)
      : "";
  return codes.has(code) ? code : "runtime_error";
}
// Deliberately excludes messages, stacks, SQL, parameters and provider content.
const contexts = new AsyncLocalStorage<
  Pick<RuntimeLog, "org" | "run" | "worker" | "attempt">
>();
export function withRuntimeTrace<T>(
  context: Pick<RuntimeLog, "org" | "run" | "worker" | "attempt">,
  work: () => T,
): T {
  return contexts.run(context, work);
}
export function runtimeLog(fields: RuntimeLog) {
  console.log(
    JSON.stringify({
      component: "runtime-v2",
      ...contexts.getStore(),
      at: new Date().toISOString(),
      ...fields,
    }),
  );
}
