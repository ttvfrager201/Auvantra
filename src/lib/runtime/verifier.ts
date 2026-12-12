import type { Queries } from "./db";
import { timed } from "./dispatch";
import { hash } from "./effects";
import type { FakeOnlyGateway } from "./gateway";
import { compare } from "./language";
import { outputPath } from "./outputs";
import type { Criterion } from "./plan";
import type { Lease } from "./store";

export interface Failure {
  criterion: string;
  reason: string;
}
export async function verifyCriteria(
  tx: Queries,
  lease: Lease,
  criteria: Criterion[],
  prefix: string,
  timeoutMs: number,
  gateway?: FakeOnlyGateway,
) {
  const failures: Failure[] = [];
  for (const [index, c] of criteria.entries()) {
    const criterion = prefix + "[" + index + "]";
    if ("receipt" in c || "llm_judge" in c) {
      const node = "receipt" in c ? c.receipt : c.llm_judge.receipt;
      const [check] = await tx.query<{ ok: boolean }>(
        `select count(*)>0 and bool_and(e.status='succeeded' and r.id is not null) as ok
        from public.rt_effects e left join public.rt_receipts r on (r.org_id,r.effect_id)=(e.org_id,e.id)
        where e.org_id=$1 and e.run_id=$2 and e.node_id=$3`,
        [lease.org_id, lease.id, node],
      );
      if (!check.ok) {
        failures.push({
          criterion,
          reason: "Missing successful receipt for " + node,
        });
        continue;
      }
      if ("llm_judge" in c) {
        let confirmed = false;
        if (gateway?.fake)
          try {
            const result = await timed(timeoutMs, () =>
              gateway.chat({
                tier: "haiku",
                tools: [],
                messages: [
                  {
                    role: "user",
                    content: JSON.stringify({ node, successfulReceipt: true }),
                  },
                ],
              }),
            );
            confirmed =
              result.costMicros === 0 &&
              !result.toolCalls.length &&
              JSON.parse(result.text)?.confirmed === true;
          } catch {
            /* An unavailable judge cannot confirm evidence. */
          }
        if (!confirmed)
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
