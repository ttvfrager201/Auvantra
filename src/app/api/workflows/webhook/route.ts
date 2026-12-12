import { verifyDelivery } from "@/lib/runtime/automations/webhook";
import { acceptEvent } from "@/lib/runtime/automations/runs";
import { memberDb } from "@/lib/runtime/alex/http";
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
  let event;
  try {
    const sdk = getComposio().triggers;
    event = await verifyDelivery(
      raw,
      req.headers,
      secret,
      sdk.verifyWebhook.bind(sdk),
    );
  } catch {
    return Response.json(
      { error: "Invalid webhook signature or payload." },
      { status: 401 },
    );
  }
  const eventKey = event.key;
  try {
    const directory = await workerDatabase().rpc("rt_automation_event_owner", {
      instance: event.instance,
    });
    if (
      directory.error &&
      !["PGRST202", "42883"].includes(directory.error.code)
    )
      throw new Error("Trigger directory unavailable");
    const target = directory.data?.[0];
    if (target) {
      if (
        event.providerUser !==
        "agentos:" + target.org_id + ":" + target.user_id
      )
        return Response.json(
          { error: "Event owner mismatch" },
          { status: 403 },
        );
      const run = await acceptEvent(
        memberDb(target.user_id),
        { org: target.org_id, user: target.user_id, agent: "" },
        target.id,
        event,
      );
      if (!run) {
        const [held] = await memberDb(target.user_id).query(
          "select id from public.rt_trigger_events where org_id=$1 and trigger_id=$2 and fire_key=$3 and held",
          [target.org_id, target.id, event.key],
        );
        if (held)
          return Response.json({
            jobs: 0,
            duplicate: false,
            queued: 0,
            held: true,
          });
      }
      return Response.json({ jobs: 0, duplicate: !run, queued: run ? 1 : 0 });
    }
    const jobs = await jobEvent(
      workerDatabase(),
      eventKey,
      event.instance,
      event.account,
      event.providerUser,
      scrub(event.payload),
    );
    return Response.json({
      jobs,
      ...workflowStore().event(
        eventKey,
        event.instance,
        event.account,
        event.providerUser,
        scrub(event.payload),
      ),
    });
  } catch {
    return Response.json(
      { error: "Durable delivery storage unavailable. Retry this delivery." },
      { status: 503 },
    );
  }
}
