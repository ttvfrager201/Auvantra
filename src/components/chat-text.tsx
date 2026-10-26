import type { ReactNode } from "react";

/** Render common inline chat formatting as React text, never as raw HTML. */
export function ChatText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const pattern =
    /`([^`\n]+)`|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__/g;
  let previous = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index!;
    if (index > previous) parts.push(text.slice(previous, index));
    parts.push(
      match[1] !== undefined ? (
        <code key={index}>{match[1]}</code>
      ) : (
        <strong key={index}>{match[2] ?? match[3]}</strong>
      ),
    );
    previous = index + match[0].length;
  }
  if (previous < text.length) parts.push(text.slice(previous));
  return <>{parts}</>;
}
