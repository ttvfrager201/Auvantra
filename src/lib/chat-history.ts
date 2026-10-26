import { decodeAssistantContent } from "./chat-apps";

/** Only persisted turns enter model context; cap both messages and characters. */
export function boundedHistory(
  messages: { role: string; content: string; request_id: string }[],
  requestId: string,
  input: string,
) {
  let budget = 18000 - input.length;
  const history: { role: string; parts: { text: string }[] }[] = [];
  for (const message of messages.slice(0, 24)) {
    if (message.request_id === requestId) continue;
    const content =
      message.role === "assistant"
        ? decodeAssistantContent(message.content).content
        : message.content;
    if (content.length > budget) break;
    if (!["user", "assistant"].includes(message.role)) continue;
    budget -= content.length;
    history.unshift({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: content }],
    });
  }
  return history;
}
