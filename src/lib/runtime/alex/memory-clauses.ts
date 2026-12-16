import { cleanText } from "./context";

// Deterministic punctuation boundaries, not semantic routing. Keep original text.
export function memoryClauses(message: string): string[] {
  const clauses: string[] = [];
  let start = 0;
  for (let i = 0; i < message.length; i++) {
    if (
      ",;!?\n".includes(message[i]) ||
      (message[i] === "." &&
        (i + 1 === message.length || " \t\r\n".includes(message[i + 1])))
    ) {
      const text = message.slice(start, i).trim();
      if (text) clauses.push(text);
      start = i + 1;
    }
  }
  const tail = message.slice(start).trim();
  if (tail) clauses.push(tail);
  return clauses.slice(0, 64);
}
export function selectedMemories(
  clauses: string[],
  selection: unknown,
): string[] | null {
  if (!Array.isArray(selection) || !selection.length || selection.length > 8)
    return null;
  if (new Set(selection).size !== selection.length) return null;
  if (
    !selection.every(
      (n) => Number.isInteger(n) && n >= 1 && n <= clauses.length,
    )
  )
    return null;
  const texts = selection.map((n) => clauses[n - 1]);
  return texts.every(
    (s) => s.length >= 3 && s.length <= 256 && cleanText(s) === s,
  )
    ? texts
    : null;
}
