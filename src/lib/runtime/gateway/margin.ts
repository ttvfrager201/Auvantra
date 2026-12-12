import { z } from "zod";
import { PLAN_LIMITS, type PlanId } from "../../billing";
import type { Queries } from "../db";
const money = z.number().int().nonnegative().safe();
const plans = z.enum(["free", "starter", "pro", "business"]);
export const statement = z
  .strictObject({
    start: z.iso.date(),
    end: z.iso.date(),
    closedAndReconciled: z.boolean(),
    // Actual recognized revenue, fees and allocated infrastructure per plan, including idle orgs.
    financials: z.array(
      z.strictObject({
        plan: plans,
        revenueMicros: money.nullable(),
        paymentFeesMicros: money.nullable(),
        infraMicros: money.nullable(),
        otherOperatingMicros: money.nullable(),
        purchaseFeesMicros: money.nullable(),
      }),
    ),
  })
  .refine(
    (x) =>
      x.end > x.start &&
      new Set(x.financials.map((v) => v.plan)).size === x.financials.length,
    "Invalid period or duplicate plan",
  );
export async function margin(db: Queries, input: unknown) {
  const f = statement.parse(input);
  // A reconciliation supersedes an observation. Dispatch alone is unknown. Include late settlements of earlier attempts.
  const rows = await db.query<{
    plan_id: PlanId | null;
    kind: string;
    cost_micros: string | null;
    purchase_fee_micros: string | null;
    cost_provenance: string | null;
  }>(
    `
    select distinct on (org_id,coalesce(attempt_id,id)) plan_id,kind,cost_micros,purchase_fee_micros,cost_provenance
    from public.rt_usage_ledger where coalesce(period_start,created_at::date)>=$1::date and coalesce(period_start,created_at::date)<$2::date
    order by org_id,coalesce(attempt_id,id),case event_kind when 'reconciliation' then 3 when 'observation' then 2 else 1 end desc`,
    [f.start, f.end],
  );
  function sum(values: number[]) {
    const total = values.reduce((a, b) => a + BigInt(b), 0n);
    if (total > BigInt(Number.MAX_SAFE_INTEGER))
      throw new Error("Monetary total overflow");
    return Number(total);
  }
  const unassigned = rows.filter(
    (r) => !r.plan_id || !(r.plan_id in PLAN_LIMITS),
  ).length;
  return {
    start: f.start,
    end: f.end,
    unassigned,
    unit: "USD micros",
    targetPercent: 85,
    plans: plans.options.map((plan) => {
      const r = rows.filter((v) => v.plan_id === plan),
        finance = f.financials.find((v) => v.plan === plan);
      const revenue = finance?.revenueMicros ?? null,
        payment = finance?.paymentFeesMicros ?? null,
        infra = finance?.infraMicros ?? null,
        other = finance?.otherOperatingMicros ?? null;
      const total = (kind: string) =>
        r.some((v) => v.kind === kind && v.cost_micros === null)
          ? null
          : sum(
              r
                .filter((v) => v.kind === kind)
                .map((v) => Number(v.cost_micros)),
            );
      const model = total("model"),
        integration = total("tool"),
        estimated = r.filter((v) => v.cost_provenance === "estimated").length;
      // Operator may reconcile actual allocated purchase fees from credit-purchase invoices.
      const fees =
        finance?.purchaseFeesMicros ??
        (r.some((v) => v.kind === "model" && v.purchase_fee_micros === null)
          ? null
          : sum(r.map((v) => Number(v.purchase_fee_micros))));
      const complete =
        f.closedAndReconciled &&
        !unassigned &&
        !estimated &&
        !!finance &&
        finance.purchaseFeesMicros !== null;
      const cost = [model, integration, fees, payment, infra, other];
      const contribution =
        cost.every((n): n is number => n !== null) && revenue !== null
          ? revenue - sum(cost)
          : null;
      const percent =
        revenue && contribution !== null
          ? (100 * contribution) / revenue
          : null;
      return {
        plan,
        listPriceCents: PLAN_LIMITS[plan].priceCents,
        workCredits: PLAN_LIMITS[plan].workCredits,
        revenue,
        model,
        integration,
        purchaseFees: fees,
        paymentFees: payment,
        allocatedInfrastructure: infra,
        otherOperating: other,
        estimated,
        unknown: r.filter((v) => v.cost_micros === null).length,
        contributionMicros: contribution,
        marginPercent: percent,
        targetMet: complete && percent !== null ? percent >= 85 : null,
      };
    }),
  };
}
