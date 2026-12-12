import { once } from "node:events";
import type { Db, Queries } from "../../src/lib/runtime/db";
import {
  executeEffect,
  type Evidence,
  type ToolCall,
} from "../../src/lib/runtime/effects";
import type { Lease } from "../../src/lib/runtime/store";

// The parent owns PGlite and the fake external service. Killing this process
// loses all worker state while both services and their committed data survive.
export type Request =
  | { op: "begin" | "commit" | "rollback" | "checkpoint" }
  | { op: "query"; sql: string; values?: unknown[] }
  | { op: "tool"; call: ToolCall; key: string };

async function request<T>(message: Request): Promise<T> {
  const reply = once(process, "message");
  process.send!(message);
  const [value] = await reply;
  return value as T;
}

const queries: Queries = {
  query: <Row extends object>(sql: string, values?: unknown[]) =>
    request<Row[]>({ op: "query", sql, values }),
};
const db: Db = {
  ...queries,
  async transaction(work) {
    await request({ op: "begin" });
    let result;
    try {
      result = await work(queries);
    } catch (error) {
      await request({ op: "rollback" });
      throw error;
    }
    await request({ op: "commit" });
    return result;
  },
};

process.once(
  "message",
  async ({ lease, calls }: { lease: Lease; calls: ToolCall[] }) => {
    const provider = {
      execute: (call: ToolCall, key: string) =>
        request<Evidence>({ op: "tool", call, key }),
    };
    for (const call of calls) {
      await executeEffect(db, lease, call, provider);
      await request({ op: "checkpoint" });
    }
  },
);
