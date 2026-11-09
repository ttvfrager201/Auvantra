import { workspaceEntitlement } from "@/lib/billing";
import { workerDatabase } from "@/lib/workflows/services";
import { db } from "@/lib/db";
import { permissionRows, savePermission } from "@/lib/integration-permissions";
import { createClient } from "@/lib/supabase/server";
import { z } from "zod";
import { requireViewer, AppError, rateLimit } from "@/lib/auth";
import { getComposio, composioUserId } from "@/lib/composio";
import {
  trustedRequestOrigin,
  integrationCallbackUrl,
} from "@/lib/request-origin";
import {
  integrationCatalog,
  connectedIntegrations,
  integrationError,
} from "@/lib/integrations";
export const runtime = "nodejs";
export const maxDuration = 60;

function failure(error: unknown) {
  const e =
    error instanceof z.ZodError
      ? new AppError("Choose a valid integration.", 400)
      : integrationError(error);
  return Response.json({ error: e.message }, { status: e.status });
}
export async function GET(req: Request) {
  try {
    const viewer = await requireViewer();
    const connectionId = z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,150}$/)
      .optional()
      .parse(new URL(req.url).searchParams.get("connectionId") || undefined);
    if (new URL(req.url).searchParams.get("statusOnly") === "1") {
      return Response.json(await connectedIntegrations(viewer, connectionId), {
        headers: { "Cache-Control": "no-store" },
      });
    }
    const database = await createClient();
    const agents = await database
      .from("agents")
      .select("id,name")
      .eq("organization_id", viewer.orgId)
      .is("deleted_at", null);
    if (agents.error) throw new AppError("Could not load AI employees.", 503);
    const [apps, connections, plan] = await Promise.all([
      integrationCatalog(),
      connectedIntegrations(viewer, connectionId),
      workspaceEntitlement(workerDatabase(), viewer),
    ]);
    return Response.json(
      {
        apps,
        plan: plan.plan,
        applicationLimit: plan.applications,
        total: apps.length,
        ...connections,
        agents: agents.data,
        permissions: permissionRows(db(), viewer),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return failure(error);
  }
}
export async function POST(req: Request) {
  try {
    const origin = trustedRequestOrigin(req, process.env.APP_URL);
    if (!origin) throw new AppError("Request origin is not allowed.", 403);
    const viewer = await requireViewer();
    rateLimit("composio-connect:" + viewer.id, 10);
    if (!req.headers.get("content-type")?.startsWith("application/json"))
      throw new AppError("Send JSON.", 415);
    const raw = await req.text();
    if (raw.length > 1000) throw new AppError("Request too large.", 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new AppError("Invalid JSON.", 400);
    }
    const { slug, source } = z
      .object({
        slug: z.string().regex(/^[a-z0-9_-]{1,100}$/),
        source: z.enum(["integrations", "chat"]).default("integrations"),
      })
      .strict()
      .parse(body);
    const app = (await integrationCatalog()).find((app) => app.slug === slug);
    if (!app) throw new AppError("Integration not found.", 404);
    if (app.noAuth) return Response.json({ noAuth: true });
    await workspaceEntitlement(workerDatabase(), viewer);
    const returnUrl = integrationCallbackUrl(origin, process.env.APP_URL);
    const callbackUrl =
      source === "chat"
        ? new URL("/integrations/complete", returnUrl).href
        : returnUrl;
    const slots = await workerDatabase().rpc("ai_reserve_app_slot", {
      p_org: viewer.orgId,
      p_slug: slug,
      p_connected: (await connectedIntegrations(viewer)).connected,
    });
    if (slots.error)
      throw new AppError(
        slots.error.message.includes("limit reached")
          ? slots.error.message
          : "Application capacity could not be verified.",
        slots.error.message.includes("limit reached") ? 409 : 503,
      );
    const session = await getComposio().sessions.create(
      composioUserId(viewer),
      { toolkits: [slug], manageConnections: { callbackUrl } },
    );
    const connection = await session.authorize(slug, {
      callbackUrl,
    });
    if (
      !connection.redirectUrl ||
      new URL(connection.redirectUrl).protocol !== "https:"
    )
      throw new AppError(
        "Composio did not return an authorization link for this app.",
        503,
      );
    return Response.json({
      redirectUrl: connection.redirectUrl,
      connectionId: connection.id,
    });
  } catch (error) {
    return failure(error);
  }
}

async function manage(req: Request, disconnect: boolean) {
  try {
    if (!trustedRequestOrigin(req, process.env.APP_URL))
      throw new AppError("Request origin is not allowed.", 403);
    const viewer = await requireViewer();
    const raw = await req.text();
    if (raw.length > 2000) throw new AppError("Request too large.", 413);
    const input = z
      .object({
        accountId: z.string().regex(/^[a-zA-Z0-9_-]{1,150}$/),
        agentId: z.union([z.uuid(), z.literal("*")]).default("*"),
        mode: z.enum(["read", "ask", "allow", "block"]).optional(),
      })
      .strict()
      .parse(JSON.parse(raw));
    const connections = await connectedIntegrations(viewer);
    if (!connections.accounts.some((a) => a.id === input.accountId))
      throw new AppError("Connected account not found.", 404);
    if (disconnect) {
      await getComposio().connectedAccounts.delete(input.accountId);
      const removed = connections.accounts.find(
        (a) => a.id === input.accountId,
      );
      if (
        removed &&
        !connections.accounts.some(
          (a) => a.id !== input.accountId && a.slug === removed.slug,
        )
      ) {
        const freed = await workerDatabase()
          .from("billing_app_slots")
          .delete()
          .eq("organization_id", viewer.orgId)
          .eq("slug", removed.slug);
        if (freed.error)
          throw new AppError(
            "App disconnected, but its usage slot could not be released. Retry this action or contact support.",
            503,
          );
      }
      // Remove saved grants: reconnecting must require a fresh choice.
      permissionRows(db(), viewer);
      db()
        .prepare(
          "DELETE FROM integration_permissions WHERE org_id=? AND user_id=? AND account_id=?",
        )
        .run(viewer.orgId, viewer.id, input.accountId);
    } else {
      if (!input.mode) throw new AppError("Choose an approval mode.", 400);
      if (input.agentId !== "*") {
        const database = await createClient();
        const agent = await database
          .from("agents")
          .select("id")
          .eq("id", input.agentId)
          .eq("organization_id", viewer.orgId)
          .is("deleted_at", null)
          .single();
        if (!agent.data) throw new AppError("AI employee not found.", 404);
      }
      savePermission(db(), viewer, input.accountId, input.agentId, input.mode);
    }
    return Response.json({ success: true });
  } catch (error) {
    return failure(error);
  }
}
export async function PATCH(req: Request) {
  return manage(req, false);
}
export async function DELETE(req: Request) {
  return manage(req, true);
}
