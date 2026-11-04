import { requireViewer, AppError } from "@/lib/auth";
import { db } from "@/lib/db";
import { ProcedureMemory } from "@/lib/procedure-memory";
import { trustedRequestOrigin } from "@/lib/request-origin";
import { readWorkflowBody } from "@/lib/workflows/http";
import { z } from "zod";
export const runtime = "nodejs";
function failure(error: unknown) {
  return Response.json(
    {
      error:
        error instanceof AppError
          ? error.message
          : "Could not update procedure memory.",
    },
    {
      status:
        error instanceof AppError
          ? error.status
          : error instanceof z.ZodError
            ? 400
            : 503,
    },
  );
}
export async function GET() {
  try {
    const user = await requireViewer(true);
    return Response.json(
      { procedures: new ProcedureMemory(db()).list(user) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return failure(error);
  }
}
export async function POST(request: Request) {
  try {
    if (!trustedRequestOrigin(request, process.env.APP_URL))
      throw new AppError("Request origin is not allowed.", 403);
    const user = await requireViewer(true);
    const input = z
      .object({
        userId: z.string().max(150),
        accountId: z.string().max(150),
        tool: z.string().max(150),
        version: z.string().max(150),
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        status: z.enum(["disabled", "revoked"]),
      })
      .parse(JSON.parse(await readWorkflowBody(request, 4000)));
    return Response.json({
      changed: new ProcedureMemory(db()).control(user, input, input.status),
    });
  } catch (error) {
    return failure(error);
  }
}
