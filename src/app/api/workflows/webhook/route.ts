import { readWorkflowBody } from "@/lib/workflows/http";
import { AppError } from "@/lib/security";
import { getComposio } from "@/lib/composio";
import { jobEvent } from "@/lib/jobs/scheduler";
import { workerDatabase } from "@/lib/workflows/services";
import { workflowStore, scrub } from "@/lib/workflows/services";
export const runtime = "nodejs";
export async function GET() {
  return Response.json(
    {
      service: "agentos-composio-webhook",
      configured: !!process.env.COMPOSIO_WEBHOOK_SECRET,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export async function POST(req: Request) {
  const secret = process.env.COMPOSIO_WEBHOOK_SECRET;
  if (!secret)
    return Response.json({ error: "Webhook not configured." }, { status: 503 });
  let raw: string;
  try {
    raw = await readWorkflowBody(req, 1000000);
  } catch (e) {
    return Response.json(
      { error: e instanceof AppError ? e.message : "Invalid request body." },
      { status: e instanceof AppError ? e.status : 400 },
    );
  }
  const id = req.headers.get("webhook-id") || "";
  const timestamp = req.headers.get("webhook-timestamp") || "";
  // Enforce timestamp tolerance independently of optional SDK defaults.
  if (
    !id ||
    !/^\d+$/.test(timestamp) ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
  )
    return Response.json(
      { error: "Invalid delivery timestamp." },
      { status: 401 },
    );
  let verified;
  try {
    verified = await getComposio().triggers.verifyWebhook({
      payload: raw,
      signature: req.headers.get("webhook-signature") || "",
      id,
      timestamp,
      tolerance: 300,
      secret,
    });
  } catch {
    return Response.json(
      { error: "Invalid webhook signature or payload." },
      { status: 401 },
    );
  }
  const p = verified.payload;
  // V1 events lack sufficient account identity and are deliberately rejected.
  if (!p.id || !p.metadata?.connectedAccount?.id || !p.userId)
    return Response.json(
      {
        error:
          "Use a webhook payload version with trigger, account, and user identity.",
      },
      { status: 400 },
    );
  // V3 event IDs remain stable even when an operator redelivers with a new message ID.
  const providerEvent = verified.rawPayload;
  const eventKey =
    verified.version === "V3" &&
    "id" in providerEvent &&
    typeof providerEvent.id === "string"
      ? "event:" + providerEvent.id
      : "delivery:" + id;
  try {
    const jobs = await jobEvent(
      workerDatabase(),
      eventKey,
      p.id,
      p.metadata.connectedAccount.id,
      p.userId,
      scrub(p.payload),
    );
    return Response.json({
      jobs,
      ...workflowStore().event(
        eventKey,
        p.id,
        p.metadata.connectedAccount.id,
        p.userId,
        scrub(p.payload),
      ),
    });
  } catch {
    return Response.json(
      { error: "Durable delivery storage unavailable. Retry this delivery." },
      { status: 503 },
    );
  }
}
