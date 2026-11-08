import { AppError, requireViewer } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export async function GET() {
  try {
    const user = await requireViewer(true);
    const database = await createClient();
    const { data, error } = await database
      .from("ai_jobs")
      .select("id,objective,updated_at,state")
      .eq("organization_id", user.orgId)
      .eq("user_id", user.id)
      .eq("status", "completed")
      .is("state->>archivedAt", null)
      .order("updated_at", { ascending: false })
      .limit(100);
    if (error) throw new AppError("Could not check completed jobs.", 503);
    return Response.json(
      {
        jobs: (data || [])
          .filter(
            (job) => !job.state?.outcome || job.state.outcome === "completed",
          )
          .map(({ id, objective, updated_at }) => ({
            id,
            objective,
            updated_at,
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
            : "Could not check completed jobs.",
      },
      { status: error instanceof AppError ? error.status : 503 },
    );
  }
}
