import { providerEvidence } from "../../src/lib/runtime/alex/provider-evidence";
import { setTimeout as sleep } from "node:timers/promises";
import {
  ToolError,
  type Evidence,
  type Json,
  type ToolCall,
  type ToolProvider,
} from "../../src/lib/runtime/effects";
import type {
  AiGateway,
  ChatRequest,
  ChatResponse,
} from "../../src/lib/runtime/gateway";

type Reply = Evidence | ToolError | ((call: ToolCall) => Evidence);
export class FakeComposio implements ToolProvider {
  private scripts = new Map<string, Reply[]>();
  readonly calls: { tool: string; key: string }[] = [];

  constructor(readonly latencyMs = 0) {}

  script(tool: string, ...replies: Reply[]) {
    this.scripts.set(tool, replies);
  }

  response(tool: string, data: Json, outputSchema: unknown) {
    this.script(tool, (call) =>
      providerEvidence(
        { data, successful: true, error: null, log_id: "fixture-log" },
        call.mode === "write",
        outputSchema,
      ),
    );
  }

  pages(tool: string, pages: Json[][]) {
    this.script(
      tool,
      ...pages.map((items, index) => (call: ToolCall) => {
        const args = call.args as { cursor?: string };
        if ((args.cursor ?? "0") !== String(index))
          throw new Error("Unexpected cursor");
        return {
          summary: {
            items,
            nextCursor: index + 1 < pages.length ? String(index + 1) : null,
          },
        };
      }),
    );
  }

  async execute(call: ToolCall, key: string) {
    this.calls.push({ tool: call.tool, key });
    if (this.latencyMs) await sleep(this.latencyMs);
    const reply = this.scripts.get(call.tool)?.shift();
    if (!reply) throw new Error("Unscripted tool call");
    if (reply instanceof ToolError) throw reply;
    return typeof reply === "function" ? reply(call) : reply;
  }
}

export class FakeGateway implements AiGateway {
  readonly fake = true;
  calls = 0;
  constructor(private readonly replies: ChatResponse[]) {}
  async generate(
    request: import("../../src/lib/runtime/gateway/policy").Generation,
  ) {
    const r = await this.chat({
      tier: "haiku",
      messages: request.messages,
      tools: request.tools,
    });
    return {
      text: r.text,
      toolCalls: r.toolCalls,
      finish: "stop",
      provider: "fake",
      executionId: null,
      model: r.model,
      reportedMicros: r.costMicros,
      usage: {
        input: r.usage.inputTokens,
        output: r.usage.outputTokens,
        cacheRead: r.usage.cachedTokens,
        cacheWrite: 0,
        reasoning: 0,
      },
    };
  }
  async chat(_request: ChatRequest) {
    this.calls++;
    const reply = this.replies.shift();
    if (!reply) throw new Error("Unscripted gateway call");
    return reply;
  }
}
