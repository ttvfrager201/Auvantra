import Link from "next/link";
import { BrandLogo } from "@/components/brand-logo";
import { runtimeRole } from "@/lib/deployment";
import { backendJson } from "@/lib/backend-workspace";
import { requireBillingAdmin } from "@/lib/billing-admin";
import { AppError } from "@/lib/security";
import { workerDatabase } from "@/lib/workflows/services";
import { PLAN_LIMITS } from "@/lib/billing";
import { financialSummary, type CostObservation } from "@/lib/billing-finances";
export const dynamic = "force-dynamic";
export default async function BillingAdmin() {
  try {
    await requireBillingAdmin();
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 403) throw error;
    return (
      <main className="agentos ao-route-state">
        <BrandLogo size={48} />
        <h1>Administrator access required.</h1>
        <p>
          This financial report is available only to authorized administrators.
          Your workspace billing is available from Billing &amp; usage.
        </p>
        <div>
          <Link className="button primary" href="/dashboard/billing">
            Workspace billing
          </Link>
          <Link className="button" href="/login">
            Sign in
          </Link>
        </div>
      </main>
    );
  }
  const { data, error } =
    runtimeRole() === "frontend"
      ? {
          data: (await backendJson<{ plans: unknown[] }>("/api/admin/billing"))
            .plans,
          error: null,
        }
      : await workerDatabase().rpc("ai_billing_finances");
  if (error) throw new Error("Financial reporting unavailable");
  const rows = data as {
    plan: "starter" | "pro" | "business";
    subscribers: number;
    costs: CostObservation[];
    failures: number;
    retries: number;
    outliers: { organization_id: string; quantity: number }[];
  }[];
  return (
    <main className="agentos ao-admin">
      <header>
        <Link href="/dashboard">
          <BrandLogo size={38} />
          AUVANTRA
        </Link>
        <Link href="/dashboard/billing">Workspace billing</Link>
      </header>
      <h1>Contribution &amp; costs</h1>
      <p>
        70% target contribution margin. Recorded costs may be incomplete or
        estimated.
      </p>
      <table
        style={{ width: "100%", textAlign: "left", borderSpacing: "12px 20px" }}
      >
        <thead>
          <tr>
            {[
              "Plan",
              "Subscribers",
              "MRR",
              "Target direct cost / subscriber",
              "AI / integrations / Stripe / infrastructure",
              "Recorded costs",
              "Margin",
              "Coverage",
            ].map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const f = financialSummary(
              PLAN_LIMITS[row.plan].priceCents,
              row.subscribers,
              row.costs,
            );
            return (
              <tr key={row.plan}>
                <th>{row.plan}</th>
                <td>{row.subscribers}</td>
                <td>${f.revenue.toFixed(2)}</td>
                <td>${f.targetDirectCostPerSubscriber.toFixed(2)}</td>
                <td>
                  {Object.values(f.costsByCategory)
                    .map((v) => (v === null ? "Unknown" : `$${v.toFixed(4)}`))
                    .join(" / ")}
                </td>
                <td>
                  ${f.recordedCost.toFixed(4)}
                  {f.marginAlert && " · Above target budget"}
                </td>
                <td>
                  {f.margin === null
                    ? "Unknown"
                    : `${(f.margin * 100).toFixed(1)}% ${f.verified ? "measured" : "modeled"}`}
                </td>
                <td>
                  {f.complete
                    ? "Complete"
                    : `Missing: ${f.missingCategories.join(", ")}; ${f.unknownObservations} unknown observations`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.map((row) => (
        <section key={row.plan}>
          <h2>{row.plan} execution</h2>
          <p>
            {row.failures} failed jobs · {row.retries} attempts
          </p>
          <details>
            <summary>Highest resource usage</summary>
            <ul>
              {row.outliers.map((o) => (
                <li key={o.organization_id}>
                  {o.organization_id}: {o.quantity.toLocaleString()} credits
                </li>
              ))}
            </ul>
          </details>
        </section>
      ))}
    </main>
  );
}
