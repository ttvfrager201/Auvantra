import { requiresSensitiveConfirmation } from "../tool-risk";
import { createHash } from "node:crypto";
import { stableToolKey } from "../chat-tool-cache";
export type BatchStrategy =
  | "NATIVE_BATCH"
  | "COMPOUND_REQUEST"
  | "ASYNC_BATCH"
  | "BOUNDED_PARALLEL"
  | "SEQUENTIAL";
type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Obj)
    : {};
export type BatchContract = {
  strategy: "NATIVE_BATCH" | "COMPOUND_REQUEST";
  itemsField: string;
  resultsPath: string[];
  indexField: string;
  idField: string;
  statusField: string;
  statusType: "boolean" | "string";
  maxItems: number;
  fingerprint: string;
};
export type BatchCapability = {
  strategy: BatchStrategy;
  verified: boolean;
  reason: string;
  contract?: BatchContract;
};
const denied =
  /(?:GMAIL|OUTLOOK|EMAIL|MESSAGING|SEND|PAYMENT|PAYROLL|TRANSFER|DELETE|DESTROY|INVITE|PERMISSION|GRANT|REVOKE|EXECUTE|GRAPHQL|HTTP|PROXY|SQL|EMPLOYMENT|SALARY)/i;
function arrays(
  schema: unknown,
  path: string[] = [],
  depth = 0,
): { schema: Obj; path: string[] }[] {
  if (depth > 4) return [];
  const s = obj(schema);
  if (s.type === "array") return [{ schema: s, path }];
  return Object.entries(obj(s.properties)).flatMap(([key, value]) =>
    arrays(value, [...path, key], depth + 1),
  );
}
/** Arrays alone are never evidence of write batching. Both operation semantics and per-item result correlation must be explicit. */
export function discoverBatchCapability(tool: {
  slug: string;
  name?: string;
  description?: string;
  inputParameters?: unknown;
  outputParameters?: unknown;
  output_parameters?: unknown;
}): BatchCapability {
  const identity = `${tool.slug} ${tool.name || ""}`;
  const text = `${identity} ${tool.description || ""}`;
  const fallback = (reason: string): BatchCapability => ({
    strategy: "SEQUENTIAL",
    verified: false,
    reason,
  });
  if (
    denied.test(identity) ||
    requiresSensitiveConfirmation(
      tool.slug.replace(/_(?:BATCH|BULK|MULTI)(?=_|$)/g, ""),
    )
  )
    return fallback(
      "Operation requires separate strict policy; no batching inference.",
    );
  if (
    !/\b(?:batch|bulk|multiple|multi[- ](?:record|operation)|transactional)\b/i.test(
      text.replaceAll("_", " "),
    ) ||
    !/\b(?:create|update|insert|upsert|append)\b/i.test(
      text.replaceAll("_", " "),
    )
  )
    return fallback("No explicit provider batch-write contract.");
  if (/asynchronous|async\b|submit.{0,20}(?:import|job)/i.test(text))
    return {
      strategy: "ASYNC_BATCH",
      verified: false,
      reason:
        "Async submission requires a verified status/reconciliation adapter; do not infer completion.",
    };
  const input = obj(tool.inputParameters);
  const candidates = Object.entries(obj(input.properties)).filter(
    ([, value]) =>
      obj(value).type === "array" && obj(obj(value).items).type === "object",
  );
  if (candidates.length !== 1)
    return fallback("Input record mapping is missing or ambiguous.");
  const [itemsField, array] = candidates[0];
  const itemSchema = obj(obj(array).items);
  const fields = obj(itemSchema.properties);
  if (fields.method || fields.query || fields.mutation)
    return fallback(
      "Raw request/mutation composition is not a verified record operation.",
    );
  if (!Object.keys(obj(itemSchema.properties)).length)
    return fallback("Record array has no concrete item schema.");
  const results = arrays(
    tool.outputParameters || tool.output_parameters,
  ).filter(({ schema }) => {
    const p = obj(obj(schema.items).properties);
    const correlation = obj(p.index);
    const explicitlyZeroBased =
      correlation.minimum === 0 &&
      /(?:zero[- ]based|0[- ]based).*(?:input|submitted)|(?:input|submitted).*?(?:zero[- ]based|0[- ]based)/i.test(
        String(correlation.description || ""),
      );
    return (
      explicitlyZeroBased &&
      obj(p.index).type === "integer" &&
      obj(p.id).type === "string" &&
      (obj(p.success).type === "boolean" ||
        (obj(p.status).type === "string" &&
          Array.isArray(obj(p.status).enum) &&
          (obj(p.status).enum as unknown[]).includes("success") &&
          (obj(p.status).enum as unknown[]).includes("failed")))
    );
  });
  if (results.length !== 1)
    return fallback("No unambiguous indexed per-item receipt schema.");
  const properties = obj(obj(results[0].schema.items).properties);
  const statusType =
    obj(properties.success).type === "boolean" ? "boolean" : "string";
  const strategy = /multi[- ]operation|compound|transactional/i.test(text)
    ? "COMPOUND_REQUEST"
    : "NATIVE_BATCH";
  const contract: BatchContract = {
    strategy,
    itemsField,
    resultsPath: results[0].path,
    indexField: "index",
    idField: "id",
    statusField: statusType === "boolean" ? "success" : "status",
    statusType,
    maxItems: Math.min(100, Number(obj(array).maxItems) || 25),
    fingerprint: createHash("sha256")
      .update(
        stableToolKey({
          slug: tool.slug,
          input: tool.inputParameters,
          output: tool.outputParameters || tool.output_parameters,
        }),
      )
      .digest("hex"),
  };
  return {
    strategy,
    verified: true,
    reason:
      "Explicit write batching, concrete item schema and indexed provider receipts verified.",
    contract,
  };
}
export function selectBatchStrategy(
  capabilities: BatchCapability[],
  input: {
    items: number;
    remainingTools: number;
    remainingWrites: number;
    dependent?: boolean;
    maxBytes?: number;
    bytes?: number;
  },
) {
  if (input.remainingTools < 1 || input.remainingWrites < 1)
    return {
      strategy: "SEQUENTIAL" as BatchStrategy,
      chunkSize: 0,
      reason: "Configured budget exhausted; preserve remaining work.",
    };
  if (
    !input.dependent &&
    (!input.maxBytes || !input.bytes || input.bytes <= input.maxBytes)
  ) {
    const native = capabilities.find((c) => c.verified && c.contract);
    if (native)
      return {
        strategy: native.strategy,
        chunkSize: Math.min(
          input.items,
          input.remainingWrites,
          native.contract!.maxItems,
        ),
        reason: native.reason,
        contract: native.contract,
      };
  }
  return {
    strategy: "SEQUENTIAL" as BatchStrategy,
    chunkSize: 1,
    reason:
      "Use authorized single operations; no proven safe bulk/concurrency contract.",
  };
}
export type BatchItemResult = {
  index: number;
  state: "confirmed" | "failed" | "unknown";
  providerId?: string;
  failure?: string;
  retryEligible: boolean;
  providerResult?: unknown;
};
export function verifyBatchResult(
  contract: BatchContract,
  count: number,
  data: unknown,
): BatchItemResult[] {
  let value: unknown = data;
  for (const key of contract.resultsPath) value = obj(value)[key];
  const rows = Array.isArray(value) ? value : [];
  const result = Array.from({ length: count }, (_, index): BatchItemResult => ({
    index,
    state: "unknown",
    failure: "No unambiguous item receipt",
    retryEligible: false,
  }));
  const seen = new Set<number>();
  for (const raw of rows) {
    const row = obj(raw),
      index = row[contract.indexField];
    if (!Number.isInteger(index) || Number(index) < 0 || Number(index) >= count)
      continue;
    const n = Number(index);
    if (seen.has(n)) {
      result[n] = {
        index: n,
        state: "unknown",
        failure: "Duplicate correlation index",
        retryEligible: false,
      };
      continue;
    }
    seen.add(n);
    const status = row[contract.statusField],
      id = row[contract.idField];
    if (
      (contract.statusType === "boolean"
        ? status === true
        : status === "success") &&
      typeof id === "string" &&
      id.trim()
    )
      result[n] = {
        index: n,
        state: "confirmed",
        providerId: id,
        retryEligible: false,
        providerResult: raw,
      };
    else if (
      contract.statusType === "boolean" ? status === false : status === "failed"
    )
      result[n] = {
        index: n,
        state: "failed",
        failure:
          typeof row.error === "string"
            ? row.error
            : "Provider explicitly rejected item",
        retryEligible: false,
        providerResult: raw,
      };
  }
  const ids = new Map<string, number[]>();
  for (const item of result)
    if (item.state === "confirmed" && item.providerId)
      ids.set(item.providerId, [
        ...(ids.get(item.providerId) || []),
        item.index,
      ]);
  for (const indexes of ids.values())
    if (indexes.length > 1)
      for (const index of indexes)
        result[index] = {
          index,
          state: "unknown",
          failure: "Provider ID reused for multiple requested records",
          retryEligible: false,
        };
  return result;
}
