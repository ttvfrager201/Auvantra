import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Db, Queries } from "./db";
import { lockLease, type Lease } from "./store";

import {
  dispatchMark,
  observe,
  reserve,
  type Attempt,
} from "./gateway/accounting";
import { loadPolicy } from "./gateway/policy";
import { BudgetExhausted, unknownUsage } from "./gateway/types";

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export type EffectStatus =
  "planned" | "dispatched" | "succeeded" | "failed" | "unknown" | "not_applied";
type ErrorClass =
  | "retryable"
  | "auth_expired"
  | "validation"
  | "permission"
  | "permanent"
  | "not_found"
  | "unclassified";

export interface ToolCall {
  account?: string;
  signal?: AbortSignal;
  node: string;
  itemKey?: string;
  toolkit: string;
  tool: string;
  version: string;
  mode: "read" | "write";
  args: Json;
}
export interface Evidence {
  schemaWarning?: string;
  costMicros?: number;
  summary: Json;
  providerRef?: string;
  artifactId?: string;
}
export interface ToolProvider {
  execute(call: ToolCall, idempotencyKey: string): Promise<Evidence>;
}

export class ToolError extends Error {
  constructor(
    readonly reason: number | "timeout" | "unclassified",
    readonly definitelyNotApplied = false,
    readonly providerCode: string | number | null = null,
  ) {
    super("Tool request failed");
  }
  get classification(): ErrorClass {
    if (this.reason === "unclassified") return "unclassified";
    if (this.reason === 404) return "not_found";
    if (
      this.reason === "timeout" ||
      this.reason === 429 ||
      (this.reason >= 500 && this.reason <= 599)
    )
      return "retryable";
    if (this.reason === 401) return "auth_expired";
    if (this.reason === 403) return "permission";
    if (this.reason === 400 || this.reason === 422) return "validation";
    return "permanent";
  }
}

const safeProviderCodes = new Set([
  "NOT_FOUND",
  "INVALID_ARGUMENT",
  "INVALID_REQUEST",
  "PERMISSION_DENIED",
  "UNAUTHENTICATED",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "RESOURCE_EXHAUSTED",
  "RATE_LIMITED",
  "RATE_LIMIT_EXCEEDED",
  "INTERNAL",
  "UNAVAILABLE",
  "ETIMEDOUT",
  "ECONNRESET",
  "TOOL_EXECUTION_FAILED",
]);
export function providerFault(error: unknown): ToolError {
  if (error instanceof ToolError) return error;
  const record = (v: unknown): Record<string, unknown> =>
    v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const root = record(error),
    response = record(root.response);
  const body = record(response.data ?? root.data),
    nested = record(body.error),
    fault = record(root.error),
    cause = record(root.cause);
  const httpStatus = (...values: unknown[]) =>
    values
      .map((x) =>
        typeof x === "string" || typeof x === "number" ? Number(x) : NaN,
      )
      .find((x) => Number.isInteger(x) && x >= 400 && x <= 599);
  const transportStatus = httpStatus(
    root.status,
    root.statusCode,
    response.status,
  );
  const status =
    transportStatus ??
    httpStatus(
      fault.status,
      fault.statusCode,
      nested.status,
      nested.statusCode,
      body.status,
      body.statusCode,
      cause.status,
    );
  const raw = fault.code ?? nested.code ?? body.code ?? root.code ?? cause.code;
  const code =
    typeof raw === "number" && Number.isSafeInteger(raw)
      ? raw
      : typeof raw === "string" && raw.length
        ? safeProviderCodes.has(raw.toUpperCase())
          ? raw.toUpperCase()
          : "code-" + hash(raw).slice(0, 12)
        : null;
  return new ToolError(
    status ??
      (code === "ETIMEDOUT" || root.name === "TimeoutError"
        ? "timeout"
        : "unclassified"),
    transportStatus === 401 || transportStatus === 403,
    code,
  );
}
const faultMessages: Record<ErrorClass, string> = {
  not_found: "The app could not find the requested resource.",
  permission: "The app denied access.",
  auth_expired: "The connection needs to be renewed.",
  retryable: "The app is temporarily unavailable.",
  validation: "The app rejected the request.",
  permanent: "The app could not complete the request.",
  unclassified: "The app returned an unrecognized error.",
};

function canonical(value: Json): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ":" + canonical(value[key]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}
export function hash(value: Json) {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

interface Effect {
  error_class: ErrorClass | null;
  id: string;
  status: EffectStatus;
  attempt: number;
  args_hash: string;
  toolkit: string;
  tool: string;
  tool_version: string;
  effect: ToolCall["mode"];
}
export interface Receipt {
  artifact_id: string | null;
  id: string;
  effect_id: string;
  payload_hash: string;
  summary: Json;
  provider_ref: string | null;
}
type Outcome =
  | { status: "succeeded"; receipt: Receipt }
  | { status: Exclude<EffectStatus, "succeeded"> };

async function receipt(tx: Queries, org: string, id: string): Promise<Receipt> {
  const [stored] = await tx.query<Receipt>(
    "select * from public.rt_receipts where org_id=$1 and effect_id=$2",
    [org, id],
  );
  if (!stored) throw new Error("Succeeded effect is missing its receipt");
  return stored;
}

async function saveReceipt(
  tx: Queries,
  org: string,
  id: string,
  evidence: Evidence,
): Promise<Receipt> {
  const payloadHash = hash(evidence.summary);
  let artifact = evidence.artifactId ?? null;
  let summary = evidence.summary;
  const body = JSON.stringify(summary);
  if (!artifact && Buffer.byteLength(body) > 4096) {
    const [stored] = await tx.query<{ id: string }>(
      `insert into public.rt_artifacts(org_id,run_id,bytes,content,hash)
      select org_id,run_id,$3,$4,$5 from public.rt_effects where org_id=$1 and id=$2 returning id`,
      [org, id, Buffer.byteLength(body), body, payloadHash],
    );
    artifact = stored.id;
    summary = { artifact, bytes: Buffer.byteLength(body) };
  }
  const [stored] = await tx.query<Receipt>(
    `insert into public.rt_receipts(org_id,effect_id,payload_hash,summary,artifact_id,provider_ref)
    values ($1,$2,$3,$4,$5,$6) returning *`,
    [
      org,
      id,
      payloadHash,
      JSON.stringify(summary),
      artifact,
      evidence.providerRef ?? null,
    ],
  );
  await tx.query(
    "update public.rt_effects set status='succeeded',error_class=null where org_id=$1 and id=$2",
    [org, id],
  );
  return stored;
}

type Dispatch =
  | { send: true; spend?: Attempt; id: string; key: string; attempt: number }
  | { send: false; outcome: Outcome };

export interface DispatchPolicy {
  model?: boolean;
  toolPrice?: number;
  runCap?: number;
  maxAttempts: number;
  refreshAuthority?(): Promise<void>;
  beforeSend(tx: Queries, effectId: string): Promise<void>;
}

// The transaction commits before this function gives the caller permission to send.
export async function beginDispatch(
  db: Db,
  lease: Lease,
  call: ToolCall,
  policy?: DispatchPolicy,
): Promise<Dispatch> {
  const argsHash = hash(call.args);
  const key = hash([
    lease.org_id,
    lease.id,
    call.node,
    call.itemKey === undefined ? ["args", argsHash] : ["item", call.itemKey],
  ]);
  return db.transaction(async (tx) => {
    await lockLease(tx, lease);
    await tx.query(
      `insert into public.rt_effects(org_id,run_id,node_id,item_key,toolkit,tool,tool_version,effect,args_hash,idempotency_key)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (org_id,idempotency_key) do nothing`,
      [
        lease.org_id,
        lease.id,
        call.node,
        call.itemKey ?? null,
        call.toolkit,
        call.tool,
        call.version,
        call.mode,
        argsHash,
        key,
      ],
    );
    const [effect] = await tx.query<Effect>(
      "select * from public.rt_effects where org_id=$1 and idempotency_key=$2 for update",
      [lease.org_id, key],
    );
    if (
      effect.args_hash !== argsHash ||
      effect.tool !== call.tool ||
      effect.toolkit !== call.toolkit ||
      effect.tool_version !== call.version ||
      effect.effect !== call.mode
    )
      throw new Error("Effect identity changed");
    if (effect.status === "succeeded") {
      return {
        send: false,
        outcome: {
          status: "succeeded",
          receipt: await receipt(tx, lease.org_id, effect.id),
        },
      };
    }
    if (effect.status !== "planned")
      return { send: false, outcome: { status: effect.status } };
    if (
      policy &&
      !policy.model &&
      effect.error_class === "retryable" &&
      effect.attempt >= policy.maxAttempts
    )
      throw new Error("Effect attempt limit reached");
    await policy?.beforeSend(tx, effect.id);
    const [dispatch] = await tx.query<{ attempt: number }>(
      `update public.rt_effects e set status='dispatched',attempt=attempt+1
      where e.org_id=$1 and e.id=$2 and exists (select 1 from public.rt_steps s where s.org_id=e.org_id
        and s.run_id=e.run_id and s.node_id=e.node_id and s.status='running') returning attempt`,
      [lease.org_id, effect.id],
    );
    if (!dispatch) throw new Error("Step is not running");

    let spend: Attempt | undefined;
    if (!policy?.model) {
      const p = await loadPolicy(tx, lease.org_id);
      const estimate =
        p.config.integrationRates?.[
          JSON.stringify([call.toolkit, call.tool, call.version])
        ];
      const ceiling = policy?.toolPrice ?? p.budgets.unpricedToolBoundMicros;
      if (ceiling === 0 && estimate !== 0) throw new BudgetExhausted();
      if (estimate !== undefined && estimate > ceiling)
        throw new Error("Configured tool rate exceeds catalog limit");
      spend = await reserve(
        tx,
        lease,
        {
          node: call.node,
          operation: "tool/" + effect.id,
          ordinal: dispatch.attempt,
          digest: argsHash,
        },
        p,
        {
          kind: "tool",
          upper: ceiling,
          estimatedTool: estimate,
          tokens: 0,
          endpoint: call.toolkit,
          write: call.mode === "write",
          cap: policy?.runCap,
        },
      );
      if (!(await dispatchMark(tx, spend)))
        throw new Error("Attempt already dispatched");
    }
    return { send: true, spend, id: effect.id, key, attempt: dispatch.attempt };
  });
}

export async function executeEffect(
  db: Db,
  lease: Lease,
  call: ToolCall,
  provider: ToolProvider,
  timing = {
    random: Math.random,
    wait: (ms: number): Promise<void> => sleep(ms),
  },
  policy?: DispatchPolicy,
): Promise<Outcome> {
  for (;;) {
    await policy?.refreshAuthority?.();
    const dispatch = await beginDispatch(db, lease, call, policy);
    if (!dispatch.send) return dispatch.outcome;
    let evidence: Evidence;
    try {
      evidence = await provider.execute(call, dispatch.key);
    } catch (error) {
      const fault = providerFault(error);
      const classification = fault.classification;
      const detail = {
        status: typeof fault.reason === "number" ? fault.reason : null,
        providerCode: fault.providerCode,
        message:
          fault.providerCode === "MESSAGING_BUDGET"
            ? "The workspace messaging allowance could not be reserved. No message was sent."
            : fault.providerCode === "MESSAGING_POLICY"
              ? "The workspace messaging policy blocked this action before sending."
              : faultMessages[classification],
        requestId: dispatch.spend?.id ?? dispatch.id,
        attempt: dispatch.attempt,
      };
      const retry =
        call.mode === "read" &&
        ((classification === "unclassified" &&
          !policy?.model &&
          dispatch.attempt < Math.min(2, policy?.maxAttempts ?? 2)) ||
          (classification === "retryable" &&
            dispatch.attempt < (policy?.maxAttempts ?? 3)));
      const ambiguous = call.mode === "write" && !fault?.definitelyNotApplied;
      const status = ambiguous ? "unknown" : retry ? "planned" : "failed";
      await db.transaction(async (tx) => {
        await lockLease(tx, lease);
        await tx.query(
          `update public.rt_effects set status=$3,error_class=$4,error_detail=$5 where org_id=$1 and id=$2 and status='dispatched'`,
          [
            lease.org_id,
            dispatch.id,
            status,
            classification,
            JSON.stringify(detail),
          ],
        );
        if (!retry)
          await tx.query(
            "insert into public.rt_events(org_id,run_id,type,data) values($1,$2,'provider_error',$3)",
            [
              lease.org_id,
              lease.id,
              JSON.stringify({
                effectId: dispatch.id,
                classification,
                ...detail,
              }),
            ],
          );
        if (dispatch.spend)
          await observe(tx, dispatch.spend, {
            cost: null,
            fee: null,
            provenance: "unknown",
            usage: unknownUsage(),
          });
        if (retry) {
          await tx.query(
            `insert into public.rt_events(org_id,run_id,type,data) values ($1,$2,'effect_retry',$3)`,
            [
              lease.org_id,
              lease.id,
              JSON.stringify({
                effectId: dispatch.id,
                attempt: dispatch.attempt,
                errorClass: classification,
                detail,
              }),
            ],
          );
        } else if (ambiguous) {
          await tx.query(
            "update public.rt_steps set status='blocked' where org_id=$1 and run_id=$2 and node_id=$3",
            [lease.org_id, lease.id, call.node],
          );
        }
        if (classification === "auth_expired") {
          // Fence any outstanding concurrent calls before giving up the lease.
          await tx.query("select public.rt_recover_dispatches($1,$2)", [
            lease.org_id,
            lease.id,
          ]);
          await tx.query(
            "update public.rt_runs set status='waiting_reconnection',lease_owner=null,lease_until=null where org_id=$1 and id=$2",
            [lease.org_id, lease.id],
          );
        }
      });
      if (error instanceof BudgetExhausted) throw error;
      if (!retry) return { status };
      await timing.wait(
        Math.floor((0.5 + timing.random()) * 100 * 2 ** (dispatch.attempt - 1)),
      );
      continue;
    }
    // A persistence failure after the provider returns leaves the committed
    // dispatch intact. It must never be classified as a provider rejection.
    return db.transaction(async (tx) => {
      await lockLease(tx, lease);
      if (evidence.schemaWarning)
        await tx.query(
          "insert into public.rt_events(org_id,run_id,type,data) values($1,$2,'output_schema_warning',$3)",
          [
            lease.org_id,
            lease.id,
            JSON.stringify({
              tool: call.tool.slice(0, 200),
              version: call.version.slice(0, 100),
              message: evidence.schemaWarning.slice(0, 120),
            }),
          ],
        );
      if (dispatch.spend) {
        const estimate = dispatch.spend.estimated_tool_micros;
        const cost =
          evidence.costMicros ?? (estimate === null ? null : Number(estimate));
        await observe(tx, dispatch.spend, {
          cost,
          fee: cost === null ? null : 0,
          provenance:
            evidence.costMicros !== undefined
              ? "reported"
              : cost === null
                ? "unknown"
                : "estimated",
          usage: unknownUsage(),
          executionId: evidence.providerRef,
        });
      }
      return {
        status: "succeeded",
        receipt: await saveReceipt(tx, lease.org_id, dispatch.id, evidence),
      };
    });
  }
}

// Only a registered read-back probe or an explicit review supplies this result.
export async function reconcileEffect(
  db: Db,
  lease: Lease,
  effectId: string,
  result:
    { status: "succeeded"; evidence: Evidence } | { status: "not_applied" },
) {
  return db.transaction(async (tx) => {
    await lockLease(tx, lease);
    const [effect] = await tx.query(
      "select id from public.rt_effects where org_id=$1 and run_id=$2 and id=$3 and status='unknown' for update",
      [lease.org_id, lease.id, effectId],
    );
    if (!effect) throw new Error("Effect is not awaiting reconciliation");
    if (result.status === "succeeded")
      return saveReceipt(tx, lease.org_id, effectId, result.evidence);
    await tx.query(
      "update public.rt_effects set status='not_applied' where org_id=$1 and id=$2",
      [lease.org_id, effectId],
    );
    return null;
  });
}
