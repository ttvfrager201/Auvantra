/** Display-only titles. The original objective remains the execution boundary. */
export function jobTitle(objective: string) {
  const text = objective
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "Untitled job";
  const compact = (value: string) => {
    if (value.length <= 72) return value;
    const end = value.lastIndexOf(" ", 71);
    return value.slice(0, end > 40 ? end : 71).replace(/[,:;\s]+$/, "") + "…";
  };
  if (
    /\bgrades?\b/i.test(text) &&
    /\b(repl(?:y|ies)|respond)\b/i.test(text) &&
    /\b(emails?|messages?)\b/i.test(text)
  ) {
    const threshold = text.match(/\b(\d{1,3})\s*%/);
    return `Reply to emails based on grades${threshold ? ` (${threshold[1]}% cutoff)` : ""}`;
  }
  const board = text
    .match(
      /\bboard\s+(?:called|named)\s+["“']?([^"”'.!?]+?)(?:["”']|[.!?]|$)/i,
    )?.[1]
    ?.trim();
  const count = text.match(
    /\bcreate\s+(?:exactly\s+)?(\d+)\s+(?:items|records)\b/i,
  )?.[1];
  if (board && count) return compact(`Create ${count} items in ${board}`);
  const source = text.match(
    /\b(?:table|sheet)\s+(?:called|named)\s+["“']?([\w-]+)/i,
  )?.[1];
  if (source && /\bsend\b.*\bemails?\b/i.test(text))
    return compact(`Email contacts from ${source}`);
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z])|\bInstructions\s*:/);
  const action =
    /\b(create|send|check|find|review|organize|prepare|update|summarize|reply|schedule|analyze|analyse|delete|move|add|export|import|list|search)\b/i;
  let title =
    sentences.find((sentence) =>
      /^(?:(?:Alex|please)[,:]?\s+|(?:I want you to|could you|can you)\s+)*(?:create|send|check|find|review|organize|prepare|update|summarize|reply|schedule|analyze|analyse|delete|move|add|export|import|list|search)\b/i.test(
        sentence,
      ),
    ) ||
    sentences.find((sentence) => action.test(sentence)) ||
    sentences[0];
  title = title
    .replace(
      /^(?:Alex[,.:]?\s+|please\s+|(?:I want you to|could you|can you)\s+)+/i,
      "",
    )
    .replace(/\s+please[.!?]?$/i, "")
    .replace(/[.!?]+$/, "");
  return compact(title.charAt(0).toUpperCase() + title.slice(1));
}
