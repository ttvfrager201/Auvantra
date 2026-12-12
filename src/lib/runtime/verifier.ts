import type { Db, Queries } from "./db";
import { chat } from "./gateway/chat";
import { hash } from "./effects";
import type { Transport } from "./gateway/policy";
import { compare } from "./language";
import { outputPath } from "./outputs";
import type { Criterion } from "./plan";
import type { Lease } from "./store";

export interface Failure {
  criterion: string;
  reason: string;
}
async function receiptProof(tx: Queries, lease: Lease, node: string) {
  const [proof] = await tx.query<{ digest: string | null }>(
    `select case when bool_and(e.status='succeeded' and r.id is not null)
    then md5(string_agg(r.id::text,',' order by r.id)) end digest
    from public.rt_effects e left join public.rt_receipts r on (r.org_id,r.effect_id)=(e.org_id,e.id)
    where e.org_id=$1 and e.run_id=$2 and e.node_id=$3`,
    [lease.org_id, lease.id, node],
  );
  return proof.digest;
}
export async function confirmations(
  db: Db,
  lease: Lease,
  criteria: Criterion[],
  prefix: string,
  ms: number,
  transport?: Transport,
) {
  const confirmed = new Map<string, string>();
  if (!transport) return confirmed;
  for (const [index, c] of criteria.entries()) {
    if (!("llm_judge" in c)) continue;
    const node = c.llm_judge.receipt,
      key = prefix + "[" + index + "]";
    const proof = await receiptProof(db, lease, node);
    if (!proof) continue;
    try {
      const result = await chat(
        { db, lease, node, transport, signal: AbortSignal.timeout(ms) },
        {
          operation: "judge/" + key + "/" + proof,
          purpose: "judge",
          risk: "low",
          optional: true,
          messages: [
            {
              role: "user",
              content: JSON.stringify({ node, successfulReceipt: true }),
            },
          ],
          schema: {
            type: "object",
            properties: { confirmed: { type: "boolean" } },
            required: ["confirmed"],
            additionalProperties: false,
          },
        },
      );
      if (JSON.parse(result.text).confirmed === true) confirmed.set(key, proof);
    } catch {
      /* A missing confirmation fails the original criterion. */
    }
  }
  return confirmed;
}
export async function verifyCriteria(
  tx: Queries,
  lease: Lease,
  criteria: Criterion[],
  prefix: string,
  confirmations: Map<string, string>,
) {
  const failures: Failure[] = [];
  for (const [index, c] of criteria.entries()) {
    const criterion = prefix + "[" + index + "]";
    if ("receipt" in c || "llm_judge" in c) {
      const node = "receipt" in c ? c.receipt : c.llm_judge.receipt;
      const proof = await receiptProof(tx, lease, node);
      if (!proof) {
        failures.push({
          criterion,
          reason: "Missing successful receipt for " + node,
        });
        continue;
      }
      if ("llm_judge" in c) {
        if (confirmations.get(criterion) !== proof)
          failures.push({
            criterion,
            reason: "Receipt confirmation unavailable for " + node,
          });
      }
      continue;
    }
    const path = "count" in c ? c.count : c.path;
    const value = await outputPath(tx, lease, path);
    let ok = false;
    try {
      if (value !== undefined)
        ok =
          "count" in c
            ? Array.isArray(value) && compare(value.length, c.value, c.op)
            : "equals" in c
              ? hash(value) === hash(c.equals)
              : compare(value, c.value, c.op);
    } catch {
      /* Missing or incompatible evidence fails closed. */
    }
    if (!ok)
      failures.push({ criterion, reason: "Unsatisfied " + JSON.stringify(c) });
  }
  return failures;
}
