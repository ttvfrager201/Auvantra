/** Explicitly opted-in, real app reads only. Never permits writes or approvals. */
import { liveTestIdentity } from "./lib/live-test-identity";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  workflowServices,
  workerDatabase,
} from "../src/lib/workflows/services";
import type { Run } from "../src/lib/workflows/store";
import { createChatTools } from "../src/lib/chat-tools";
import { chatToolServices } from "../src/lib/chat-tool-services";
import { generateToolChat, type ChatMetrics } from "../src/lib/chat-generation";
import { geminiConfig } from "../src/lib/gemini";
import { encodeAssistantContent } from "../src/lib/chat-apps";
async function main() {
  if (!process.argv.includes("--live-reads"))
    throw new Error(
      "Pass --live-reads to test authorized integrations; writes are disabled.",
    );
  const identity = liveTestIdentity();
  const run = {
    id: randomUUID(),
    org_id: identity.orgId,
    user_id: identity.userId,
    employee_id: identity.employeeId,
  } as Run;
  const database = workerDatabase();
  const viewer = await workflowServices(database).identity(run);
  const agent = await database
    .from("agents")
    .select("id")
    .eq("id", run.employee_id)
    .eq("organization_id", viewer.orgId)
    .eq("status", "active")
    .is("deleted_at", null)
    .single();
  if (!agent.data)
    throw new Error("The existing authorized employee is unavailable.");
  for (const question of [
    "Check if I got a sale",
    "What's new in my Monday account?",
  ]) {
    const conversationId = randomUUID(),
      requestId = randomUUID();
    const created = await database.from("chat_conversations").insert({
      id: conversationId,
      organization_id: viewer.orgId,
      user_id: viewer.id,
      agent_id: agent.data.id,
      title: "Read-only chat latency verification",
    });
    if (created.error)
      throw new Error(
        "Cannot create isolated chat verification context: " +
          created.error.message,
      );
    const claimed = await database.rpc("claim_chat_turn", {
      p_conversation: conversationId,
      p_request: requestId,
      p_input: question,
    });
    if (claimed.error)
      throw new Error(
        "Cannot claim verification turn: " + claimed.error.message,
      );
    const started = performance.now();
    const operations: { operation: string; elapsedMs: number }[] = [];
    let metrics: ChatMetrics | undefined;
    let result: Awaited<ReturnType<typeof generateToolChat>> | undefined;
    let failure: string | undefined;
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(50000);
    const signal = AbortSignal.any([controller.signal, deadline]);
    try {
      const services = chatToolServices(
        viewer,
        signal,
        { conversationId, requestId },
        undefined,
        {
          database,
          readOnly: true,
          onOperation: (operation, elapsedMs) =>
            operations.push({ operation, elapsedMs }),
        },
      );
      const tools = createChatTools(services, () => {});
      const runTool = tools.run.bind(tools);
      tools.run = async (name, args) => {
        const response = await runTool(name, args);
        if (response.error)
          operations.push({
            operation: `tool_error:${name}:${String(response.error).slice(0, 180)}`,
            elapsedMs: 0,
          });
        return response;
      };
      const { client, model } = await geminiConfig();
      result = await generateToolChat({
        client,
        model,
        contents: [{ role: "user", parts: [{ text: question }] }],
        systemInstruction:
          "You are Alex. Perform only the requested read-only investigation using authorized connected accounts. Do not execute writes. If no sales source is connected say so. A sale requires actual order/payment/deal evidence; never infer one from names or unread messages. For Monday investigate recent items and updates/comments using actual available tools. No baseline is provided; do not claim a comparison.",
        tools,
        signal,
        emit: () => {},
        onMetrics: (m) => {
          metrics = m;
        },
      });
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      controller.abort();
    }
    console.log(
      JSON.stringify({
        question,
        elapsedMs: Math.round(performance.now() - started),
        metrics,
        operations,
        successfulExecutions:
          result?.receipts.filter((r) => r.successful).length || 0,
        tools: result?.receipts.map((r) => ({
          tool: r.tool,
          successful: r.successful,
          error: r.error,
        })),
        answer: result?.answer,
        failure,
        timeoutCause: deadline.aborted
          ? `HTTP safety deadline during ${metrics?.phase || "setup"}`
          : failure?.toLowerCase().includes("timeout")
            ? `Provider or scheduler timeout during ${metrics?.phase || "setup"}`
            : undefined,
      }),
    );
    const saved = await database.rpc("finish_chat_turn", {
      p_conversation: conversationId,
      p_request: requestId,
      p_content: encodeAssistantContent(
        result?.answer ||
          "Read-only verification interrupted; no unverified result is claimed.",
        [],
        result?.receipts || [],
      ),
    });
    if (saved.error)
      console.log(JSON.stringify({ cleanupWarning: saved.error.message }));
  }
}
main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Read-only verification failed.",
  );
  process.exitCode = 1;
});
