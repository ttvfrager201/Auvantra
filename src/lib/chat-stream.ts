import { abortable } from "./abort";
import type { ChatEvent } from "./chat-generation";
export const CHAT_RESPONSE_TIMEOUT_MS = 65000;
export type ChatStreamEvent =
  | ChatEvent
  | { type: "done"; model?: string }
  | { type: "error"; error: string };

/** A done event completes the reply; a proxy need not close the connection first. */
export async function consumeChatStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onEvent: (event: ChatEvent) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const process = (line: string) => {
    if (!line.trim()) return false;
    const event = JSON.parse(line) as ChatStreamEvent;
    if (event.type === "error") throw new Error(event.error);
    if (event.type === "done") return true;
    onEvent(event);
    return false;
  };
  try {
    while (true) {
      const { value, done } = await abortable(reader.read(), signal);
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) if (process(line)) return;
      if (done) {
        if (buffer.trim() && process(buffer)) return;
        throw new Error(
          "The connection ended before the reply was saved. Retry to recover it.",
        );
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
