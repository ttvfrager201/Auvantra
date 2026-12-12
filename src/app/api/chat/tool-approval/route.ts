import { enabled, approveTurn, memberDb } from "@/lib/runtime/alex/http";
import { approvalStatus } from "@/lib/runtime/alex/approval-status";
import { bindModelScope } from "@/lib/model-context";
import { schemaFingerprint } from "@/lib/procedure-memory";
import { db } from "@/lib/db";
import { savePermission, permissionMode } from "@/lib/integration-permissions";
import { connectedIntegrations } from "@/lib/integrations";
import { z } from "zod";
import { requireViewer } from "@/lib/auth";
import { trustedRequestOrigin } from "@/lib/request-origin";
import { verifyToolApproval } from "@/lib/tool-approval";
import { chatToolServices } from "@/lib/chat-tool-services";
import { createClient } from "@/lib/supabase/server";
import { normalizedResultSchema, normalizeToolResult } from "@/lib/tool-result";
import {
  decodeAssistantContent,
  encodeAssistantContent,
  type ChatReceipt,
} from "@/lib/chat-apps";
export const runtime = "nodejs";
export async function POST(req: Request) {
  try {
    if (!trustedRequestOrigin(req, process.env.APP_URL))
      return Response.json(
        { error: "Request origin is not allowed." },
        { status: 403 },
      );
    const viewer = await requireViewer();
    if (Number(req.headers.get("content-length")) > 40000)
      throw new Error("Approval request too large.");
    const { token, mode } = z
      .object({
        token: z.string().max(30000),
        mode: z.enum(["once", "allow", "status"]).default("once"),
      })
      .strict()
      .parse(await req.json());
    if (mode === "status")
      return Response.json(
        await approvalStatus(
          memberDb(viewer.id),
          viewer.orgId,
          viewer.id,
          token,
        ),
        { headers: { "Cache-Control": "private, no-store" } },
      );
    if (token.startsWith("wf:")) {
      const [, id, digest] = token.split(":");
      const { memberDb } = await import("@/lib/runtime/alex/http");
      const { activate, version } =
        await import("@/lib/runtime/automations/compiler");
      const db = memberDb(viewer.id),
        owner = { org: viewer.orgId, user: viewer.id };
      const v = await version(db, owner, z.uuid().parse(id));
      await activate(db, { ...owner, agent: v.agent_id }, v.id, digest);
      return Response.json({
        receipt: {
          tool: "activate_workflow",
          name: v.spec.name,
          toolkit: "runtime",
          successful: true,
          preview: "Workflow version activated.",
          at: new Date().toISOString(),
        },
      });
    }
    if (token.startsWith("rt:")) {
      if (!(await enabled(await createClient(), viewer.orgId)))
        throw new Error("Runtime chat unavailable");
      return Response.json(await approveTurn(viewer, token));
    }
    const proposal = verifyToolApproval(token, viewer.orgId, viewer.id);
    const database = await createClient();
    const conversation = await database
      .from("chat_conversations")
      .select("agent_id")
      .eq("id", proposal.conversationId)
      .eq("user_id", viewer.id)
      .eq("organization_id", viewer.orgId)
      .single();
    if (!conversation.data) throw new Error("Conversation unavailable.");
    const agent = await database
      .from("agents")
      .select("id")
      .eq("id", conversation.data.agent_id)
      .eq("organization_id", viewer.orgId)
      .eq("status", "active")
      .is("deleted_at", null)
      .single();
    if (!agent.data) throw new Error("This agent is unavailable or paused.");
    // Require a saved turn: approval cannot race an in-progress model response.
    const saved = await database
      .from("chat_messages")
      .select("id,content")
      .eq("conversation_id", proposal.conversationId)
      .eq("request_id", proposal.requestId)
      .eq("role", "assistant")
      .single();
    if (!saved.data)
      throw new Error("Wait for the reply to finish before approving.");
    const content = decodeAssistantContent(saved.data.content);
    if (!content.receipts?.some((r) => r.approval?.token === token))
      throw new Error("This approval is no longer pending.");
    bindModelScope(viewer, proposal.requestId);
    const services = chatToolServices(
      viewer,
      AbortSignal.timeout(35000),
      proposal,
      {
        slug: proposal.tool,
        args: proposal.args,
        accountId: proposal.accountId,
      },
    );
    const tool = await services.describe!(proposal.tool);
    if (
      tool.version !== proposal.version ||
      (proposal.schemaFingerprint &&
        proposal.schemaFingerprint !== schemaFingerprint(tool.inputParameters))
    )
      throw new Error(
        "The tool version changed. Request a fresh action before approving.",
      );
    if (mode === "allow") {
      const connections = await connectedIntegrations(viewer);
      if (
        !connections.accounts.some(
          (a) => a.id === proposal.accountId && a.slug === tool.toolkit,
        )
      )
        throw new Error("Account is no longer connected.");
      const currentMode = permissionMode(
        db(),
        viewer,
        proposal.accountId,
        conversation.data.agent_id,
      );
      if (currentMode === "block" || currentMode === "read")
        throw new Error(
          "This account does not permit changes. Update permissions in Integrations.",
        );
      savePermission(
        db(),
        viewer,
        proposal.accountId,
        conversation.data.agent_id,
        "allow",
      );
    }
    const result = await services.execute!(tool, proposal.args);
    const receipt: ChatReceipt = {
      tool: tool.slug,
      name: tool.name.slice(0, 200),
      toolkit: tool.toolkit,
      successful: result.successful === true,
      at: new Date().toISOString(),
      preview: "",
      result: normalizedResultSchema.safeParse(result.presentation).success
        ? normalizedResultSchema.parse(result.presentation)
        : normalizeToolResult(result.data, {
            truncated: result.truncated === true,
          }),
      ...(result.error ? { error: String(result.error).slice(0, 700) } : {}),
    };
    const receipts = (content.receipts || []).map((r) =>
      r.approval?.token === token ? receipt : r,
    );
    const updated = await database
      .from("chat_messages")
      .update({
        content: encodeAssistantContent(
          content.content,
          content.apps,
          receipts,
        ),
      })
      .eq("id", saved.data.id);
    return Response.json({
      receipt,
      ...(updated.error
        ? {
            notice:
              "Action completed, but history could not be updated. Verify in the app.",
          }
        : {}),
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Approval failed." },
      { status: 400 },
    );
  }
}
