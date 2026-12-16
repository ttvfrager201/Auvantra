import type { Db } from "../db";
import { lockLease, type Lease } from "../store";
import { cleanText } from "./context";

// Parse only top-level JSON string fields, including a partial final string.
// Model decisions stay typed; no text matching is used for routing.
export function conversationPrefix(input: string): string {
  let i = 0;
  const ws = () => {
    while (i < input.length && " \r\n\t".includes(input[i])) i++;
  };
  const string = (): { text: string; complete: boolean } | null => {
    if (input[i++] !== '"') return null;
    const start = i - 1;
    while (i < input.length) {
      if (input[i] === "\\") {
        i += 2;
        continue;
      }
      if (input[i++] === '"') {
        try {
          return { text: JSON.parse(input.slice(start, i)), complete: true };
        } catch {
          return null;
        }
      }
    }
    // Incomplete escape/unicode sequences are withheld until the next chunk.
    for (let end = input.length; end > start; end--) {
      try {
        return {
          text: JSON.parse(input.slice(start, end) + '"'),
          complete: false,
        };
      } catch {}
    }
    return null;
  };
  ws();
  if (input[i++] !== "{") return "";
  let decision: string | undefined;
  while (i < input.length) {
    ws();
    const key = string();
    if (!key?.complete) return "";
    ws();
    if (input[i++] !== ":") return "";
    ws();
    const value = string();
    if (!value) return "";
    if (key.text === "decision" && value.complete) decision = value.text;
    if (key.text === "text")
      return decision && ["greet", "help", "discuss"].includes(decision)
        ? value.text
        : "";
    if (!value.complete) return "";
    ws();
    if (input[i++] !== ",") return "";
  }
  return "";
}

export function tokenStream(db: Db, lease: Lease) {
  let buffer = "",
    emitted = "",
    count = 0;
  let pending = Promise.resolve();
  return {
    onText(delta: string) {
      if (buffer.length + delta.length > 24000) return;
      buffer += delta;
      const text = conversationPrefix(buffer).slice(0, 19000);
      if (
        count >= 128 ||
        !text.startsWith(emitted) ||
        text === emitted ||
        cleanText(text) !== text
      )
        return;
      const suffix = text.slice(emitted.length);
      emitted = text;
      count++;
      pending = pending.then(() =>
        db.transaction(async (tx) => {
          await lockLease(tx, lease);
          await tx.query(
            `insert into public.rt_events(org_id,run_id,type,data) values($1,$2,'chat',$3)`,
            [
              lease.org_id,
              lease.id,
              JSON.stringify({
                type: "delta",
                text: suffix,
                provisional: true,
              }),
            ],
          );
        }),
      );
      // Attach a handler immediately; flush still propagates lease loss.
      void pending.catch(() => {});
    },
    flush: () => pending,
  };
}
