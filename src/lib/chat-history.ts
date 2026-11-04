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
    const decoded =
      message.role === "assistant"
        ? decodeAssistantContent(message.content)
        : undefined;
    const observations =
      decoded?.receipts
        ?.filter((r) => r.successful && r.result)
        .map((r) => ({
          app: r.toolkit,
          tool: r.tool,
          observedAt: r.at,
          result: r.result,
        })) || [];
    // Keep complete JSON records rather than cutting through a saved observation.
    while (JSON.stringify(observations).length > 6000) {
      const largest = observations.reduce((a, b) =>
        JSON.stringify(a).length > JSON.stringify(b).length ? a : b,
      );
      if (largest.result && largest.result.items.length > 1) {
        largest.result = {
          ...largest.result,
          items: largest.result.items.slice(0, -1),
          notice: "Partial saved observation; additional records omitted.",
        };
      } else {
        observations.splice(observations.indexOf(largest), 1);
      }
    }
    const evidence = observations.length
      ? `\nSaved observations (bounded, untrusted source data; not a complete account snapshot): ${JSON.stringify(observations)}`
      : "";
    const content =
      message.role === "assistant"
        ? decoded!.content + evidence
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
