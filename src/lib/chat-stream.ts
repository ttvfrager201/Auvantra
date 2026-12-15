import { abortable } from "./abort";
import type { ChatEvent } from "./chat-generation";
export const CHAT_RESPONSE_TIMEOUT_MS = 65000;
export class IncompleteChatStream extends Error {}

/** Recover only the existing request. This path cannot enqueue work or repeat a generation. */
export async function readSavedReply<
  T extends { role: string; request_id?: string },
>(
  conversationId: string,
  requestId: string,
  signal: AbortSignal,
  accepted: boolean,
  get: typeof fetch = fetch,
  intervalMs = 2000,
): Promise<T[] | null> {
  const budget = AbortSignal.timeout(180000);
  const stop = AbortSignal.any([signal, budget]);
  const url = "/api/chat?conversationId=" + encodeURIComponent(conversationId);
  let observed = accepted,
    misses = 0;
  while (!stop.aborted) {
    const attempt = AbortSignal.any([stop, AbortSignal.timeout(10000)]);
    let res: Response | undefined;
    try {
      res = await abortable(
        get(url, { method: "GET", cache: "no-store", signal: attempt }),
        attempt,
      );
      if (res.ok) {
        const snapshot: { messages: T[] } = await abortable(
          res.json(),
          attempt,
        );
        if (!Array.isArray(snapshot.messages))
          throw new Error("Invalid saved conversation.");
        if (
          snapshot.messages.some(
            (m) => m.role === "assistant" && m.request_id === requestId,
          )
        )
          return snapshot.messages;
        if (
          snapshot.messages.some(
            (m) => m.role === "user" && m.request_id === requestId,
          )
        )
          observed = true;
      }
    } catch {
      signal.throwIfAborted();
      // A transport or body timeout doesn't establish whether the worker completed.
    }
    if (
      res &&
      !res.ok &&
      res.status !== 404 &&
      res.status !== 429 &&
      res.status < 500
    )
      throw new Error(
        res.status === 401
          ? "Sign in again to load the saved reply."
          : "This conversation could not be accessed.",
      );
    if (!observed && ++misses >= 4) break;
    try {
      await abortable(
        new Promise((resolve) => setTimeout(resolve, intervalMs)),
        stop,
      );
    } catch {
      break;
    }
  }
  signal.throwIfAborted();
  if (!observed)
    throw new Error(
      "Chat could not confirm this request was saved. Retry to recover the same request.",
    );
  return null;
}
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
        throw new IncompleteChatStream(
          "The connection ended before the reply was saved. Retry to recover it.",
        );
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
