import { AppError, requireViewer } from "@/lib/auth";
import { billingPlans, PLAN_LIMITS } from "@/lib/billing";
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
    const plan = Object.entries(billingPlans()).find(
      ([name, value]) =>
        name === data?.plan_id && value.price && value.price === data.price_id,
    );
    const period =
      data?.period_start?.slice(0, 10) ||
      new Date().toISOString().slice(0, 7) + "-01";
    const result = await database.rpc("ai_usage_snapshot", {
      p_org: user.orgId,
      p_period: period,
    });
    if (result.error) throw new AppError("Could not load current usage.", 503);
    return Response.json(
      {
        currentPlan: plan?.[0] || null,
        active:
          !!plan &&
          data?.status === "active" &&
          Date.parse(data.period_end || "") > Date.now(),
        enforced:
          process.env.NODE_ENV === "production" ||
          process.env.BILLING_ENFORCEMENT === "true",
        canManageBilling: user.role === "owner",
        periodEnd: data?.period_end || null,
        limits: plan ? PLAN_LIMITS[plan[0] as keyof typeof PLAN_LIMITS] : null,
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
