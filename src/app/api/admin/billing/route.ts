import { requireBillingAdmin } from "@/lib/billing-admin";
import { workerDatabase } from "@/lib/workflows/services";
import { PLAN_LIMITS } from "@/lib/billing";
import { financialSummary } from "@/lib/billing-finances";
import { AppError } from "@/lib/security";
export async function GET() {
  try {
    await requireBillingAdmin();
    const database = workerDatabase();
    const result = await database.rpc("ai_billing_finances");
    if (result.error)
      throw new AppError("Financial reporting is unavailable.", 503);
    const rows = result.data as {
      plan: "starter" | "pro" | "business";
      subscribers: number;
      costs: {
        category: string;
        cost_usd: number | null;
        cost_status: string;
      }[];
      outliers: unknown[];
      failures: number;
      retries: number;
    }[];
    return Response.json(
      {
        period: new Date().toISOString().slice(0, 7),
        plans: rows.map((row) => ({
          ...row,
          ...financialSummary(
            PLAN_LIMITS[row.plan].priceCents,
            row.subscribers,
            row.costs,
          ),
        })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof AppError
            ? error.message
            : "Financial reporting unavailable.",
      },
      { status: error instanceof AppError ? error.status : 503 },
    );
  }
}
