import { fork } from "node:child_process";
import { on, once } from "node:events";
import type { Db } from "../../src/lib/runtime/db";
import type { ToolCall, ToolProvider } from "../../src/lib/runtime/effects";
import type { Lease } from "../../src/lib/runtime/store";
import type { Request } from "./crash-worker";
import type { Authority } from "../../src/lib/runtime/validator";

export async function killWorker(
  db: Db,
  lease: Lease,
  calls: ToolCall[],
  provider: ToolProvider,
  checkpoint: { receipts: number } | "beforeReceipt",
  authority?: Authority,
) {
  const child = fork(new URL("./crash-worker.ts", import.meta.url), [], {
    execArgv: ["--import", "tsx"],
    silent: false,
  });
  const controller = new AbortController();
  const messages = on(child, "message", {
    signal: controller.signal,
    close: ["exit"],
  });
  const exited = once(child, "exit");
  const timeout = setTimeout(() => controller.abort(), 30_000);
  async function next(): Promise<Request> {
    const entry = await messages.next();
    if (entry.done)
      throw new Error("Worker exited before the crash checkpoint");
    return entry.value[0] as Request;
  }
  try {
    child.send({ lease, calls, authority });
    let committed = 0;
    for (;;) {
      const message = await next();
      if (message.op === "begin") {
        await db.transaction(async (tx) => {
          child.send(nullReply);
          for (;;) {
            const operation = await next();
            if (operation.op === "commit") return;
            if (operation.op !== "query")
              throw new Error("Worker transaction aborted");
            child.send(await tx.query(operation.sql, operation.values));
          }
        });
        child.send(nullReply);
      } else if (message.op === "query") {
        child.send(await db.query(message.sql, message.values));
      } else if (message.op === "tool") {
        const evidence = await provider.execute(message.call, message.key);
        if (checkpoint === "beforeReceipt") break;
        child.send(evidence);
      } else if (message.op === "checkpoint") {
        committed++;
        if (checkpoint !== "beforeReceipt" && committed === checkpoint.receipts)
          break;
        child.send(nullReply);
      } else {
        throw new Error("Unexpected worker operation");
      }
    }
  } finally {
    child.kill("SIGKILL");
    await exited;
    clearTimeout(timeout);
    controller.abort();
  }
}

// child_process.send requires a serializable, non-null message.
const nullReply = { ok: true };
