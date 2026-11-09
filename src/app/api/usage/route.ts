import { AppError, requireViewer } from "@/lib/auth";
import { effectiveWorkspacePlan } from "@/lib/billing";
import { workerDatabase } from "@/lib/workflows/services";

export async function GET() {
  try {
    const user = await requireViewer();
    const database = workerDatabase();
    const { data, error } = await database
      .from("subscriptions")
      .select("status,plan_id,price_id,period_start,period_end")
      .eq("organization_id", user.orgId)
      .maybeSingle();
    if (error) throw new AppError("Could not check your plan allowance.", 503);
    const plan = effectiveWorkspacePlan(data);
    const period = plan.periodStart;
    const result = await database.rpc("ai_usage_snapshot", {
      p_org: user.orgId,
      p_period: period,
    });
    if (result.error) throw new AppError("Could not load current usage.", 503);
    return Response.json(
      {
        currentPlan: plan.plan,
        active: true,
        enforced: true,
        canManageBilling: user.role === "owner",
        periodEnd: plan.periodEnd,
        limits: plan,
        usage: result.data || [],
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof AppError
            ? error.message
            : "Could not check your plan allowance.",
      },
      { status: error instanceof AppError ? error.status : 503 },
    );
  }
}
