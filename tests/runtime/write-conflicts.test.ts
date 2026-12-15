import assert from "node:assert/strict";
import test from "node:test";
import type { Queries } from "../../src/lib/runtime/db";
import { hash, type Json } from "../../src/lib/runtime/effects";
import type { Lease } from "../../src/lib/runtime/store";
import type { CatalogTool } from "../../src/lib/runtime/validator";
import { disjointReviewedDeliveries } from "../../src/lib/runtime/write-conflicts";

test("Uncertain writes require verified disjoint destinations and two bound reviews", async () => {
  const action = {
    toolkit: "chat",
    tool: "CHAT_POST_MESSAGE",
    version: "v1",
    account: "acct",
    args: { channel_id: "second", text: "hello" },
  };
  const tool: CatalogTool = {
    ...action,
    effect_hints: ["createHint"],
    schema: { properties: { channel_id: { type: "string" } } },
    output_schema: {},
    scope: "write",
    concurrency: 1,
    cost_micros: 1,
  };
  const prev = { channel_id: "first", text: "hello" };
  const key = (args: Json) =>
    hash([action.toolkit, action.tool, action.version, action.account, args]);
  const row = {
    ...action,
    tool_version: "v1",
    account_id: "acct",
    args: prev,
    args_hash: hash(prev),
    action_hash: key(prev),
  };
  async function allowed(
    args: Record<string, Json>,
    historic: object[] = [row],
    approved = true,
  ) {
    const db: Queries = {
      async query<T extends object>(sql: string, values: unknown[] = []) {
        const start = Number(values[2] ?? 0);
        return (
          sql.includes("join lateral")
            ? historic
                .slice(start, start + 16)
                .map((v, i) => ({ ...v, id: String(start + i + 1) }))
            : approved
              ? [{ id: "approved" }]
              : []
        ) as T[];
      },
    };
    return disjointReviewedDeliveries(
      db,
      { org_id: "org", id: "run" } as Lease,
      "send",
      tool,
      action,
      args,
      "resource",
      key(args),
    );
  }
  assert.equal(await allowed(action.args), true);
  assert.equal(await allowed({ ...action.args, channel_id: "FIRST" }), false);
  assert.equal(await allowed({ ...action.args, cc: ["another"] }), false);
  assert.equal(await allowed({ ...action.args, recipient_id: "other" }), false);
  assert.equal(
    await allowed(action.args, [{ ...row, action_hash: "stale" }]),
    false,
  );
  assert.equal(
    await allowed(action.args, [{ ...row, args_hash: "stale" }]),
    false,
  );
  assert.equal(
    await allowed(action.args, [{ ...row, tool_version: "v0" }]),
    false,
  );
  assert.equal(
    await allowed(action.args, [{ ...row, account_id: "other" }]),
    false,
  );
  assert.equal(await allowed(action.args, []), false);
  assert.equal(await allowed(action.args, [row], false), false);
  const firstPage = Array.from({ length: 16 }, () => row);
  assert.equal(await allowed(action.args, firstPage), true);
  assert.equal(
    await allowed(action.args, [
      ...firstPage,
      { ...row, action_hash: "stale" },
    ]),
    false,
  );
});
