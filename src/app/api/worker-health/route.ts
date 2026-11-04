import { requireViewer, AppError } from "@/lib/auth";
import { QueueHealth } from "@/lib/queue-health";
import { workflowStore } from "@/lib/workflows/services";
export const runtime = "nodejs";
export async function GET() {
  try {
    await requireViewer(true);
    const store = workflowStore();
    return Response.json(
      {
        worker: store.health(),
        queues: new QueueHealth(store.database).snapshot(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof AppError
            ? error.message
            : "Worker health is unavailable.",
      },
      { status: error instanceof AppError ? error.status : 503 },
    );
  }
}
