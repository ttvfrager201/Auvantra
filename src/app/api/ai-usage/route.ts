import { requireViewer } from "@/lib/auth";
import { AppError } from "@/lib/security";
import { geminiRuntime } from "@/lib/gemini/runtime";
export const runtime = "nodejs";
export async function GET() {
  try {
    const viewer = await requireViewer(true);
    const admins = process.env.GEMINI_ADMIN_USER_IDS?.split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    if (admins?.length && !admins.includes(viewer.id))
      throw new AppError(
        "Only configured AI administrators can view deployment usage.",
        403,
      );
    const { scheduler, routes, projects } = await geminiRuntime();
    const usage = await scheduler.snapshot(routes);
    return Response.json(
      {
        ...usage,
        projects: projects.map((project) => ({
          id: project.id,
          label: project.label,
          identity: project.identity,
          keys: project.keys.map((key) => ({
            id: key.id,
            label: key.label + " · •••" + key.id.slice(-6),
          })),
        })),
        notice:
          "Deployment-wide local estimates; Google may include requests made outside AgentOS. Unknown projects share one quota pool.",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof AppError
            ? error.message
            : "AI usage is temporarily unavailable.",
      },
      { status: error instanceof AppError ? error.status : 503 },
    );
  }
}
