import { abortable } from "./abort";
import { geminiError } from "./gemini-error";
import type { ChatEvent } from "./chat-generation";
import type { ChatApp, ChatReceipt } from "./chat-apps";
type Event = ChatEvent | { type: "done"; model?: string };
export type InterruptedChat = {
  stopped: boolean;
  partial: { text: string; apps: ChatApp[]; receipts: ChatReceipt[] };
};

/** Flush immediately, propagate disconnects and always close a stalled response. */
export function createChatResponse({
  requestSignal,
  deadline,
  run,
  recover,
  onClose,
  handoff,
}: {
  requestSignal: AbortSignal;
  deadline: AbortSignal;
  run: (signal: AbortSignal, emit: (event: Event) => void) => Promise<void>;
  recover: (interrupted: InterruptedChat) => Promise<void>;
  onClose?: () => void;
  handoff?: (emit: (event: Event) => void) => boolean;
}) {
  const cancellation = new AbortController();
  const signal = AbortSignal.any([
    requestSignal,
    deadline,
    cancellation.signal,
  ]);
  const partial: InterruptedChat["partial"] = {
    text: "",
    apps: [],
    receipts: [],
  };
  const encoder = new TextEncoder();
  let connected = true;
  let completed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: Event | { type: "error"; error: string }) => {
        if (!connected) return;
        if (event.type === "delta") partial.text += event.text;
        if (event.type === "apps") partial.apps = event.apps;
        if (event.type === "tool_result")
          partial.receipts = [...partial.receipts, event.receipt].slice(-12);
        if (event.type === "done") completed = true;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        } catch {
          connected = false;
          cancellation.abort();
        }
      };
      try {
        signal.throwIfAborted();
        emit({ type: "activity", text: "Preparing your response" });
        await abortable(run(signal, emit), signal);
      } catch (error) {
        if (!completed) {
          const stopped = cancellation.signal.aborted || requestSignal.aborted;
          if (!stopped && deadline.aborted && handoff?.(emit)) return;
          if (!stopped)
            emit({ type: "error", error: geminiError(error).message });
          // Error delivery must not wait for database cleanup. Cleanup has its own deadline.
          try {
            await abortable(
              recover({ stopped, partial }),
              AbortSignal.timeout(5000),
            );
          } catch {
            /* An expired database lease also recovers an unavailable cleanup service. */
          }
        }
      } finally {
        onClose?.();
        if (connected) {
          connected = false;
          try {
            controller.close();
          } catch {
            /* Already cancelled. */
          }
        }
      }
    },
    cancel() {
      connected = false;
      cancellation.abort(new DOMException("Response stopped.", "AbortError"));
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
