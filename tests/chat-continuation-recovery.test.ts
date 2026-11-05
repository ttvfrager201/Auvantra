import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  ChatContinuationStore,
  type ChatContinuation,
} from "../src/lib/chat-continuation-store";
const viewer = {
  orgId: "org",
  id: "user",
  name: "User",
  email: "",
  role: "owner" as const,
};
function fixture() {
  const database = new DatabaseSync(":memory:");
  const store = new ChatContinuationStore(database);
  const task = {
    conversationId: "conversation",
    requestId: "request",
    agentId: "agent",
    viewer,
    state: {},
  } as ChatContinuation;
  store.save(task);
  store.transition(viewer, task.conversationId, task.requestId, "queued");
  return { database, store, task };
}
test("six exhausted slices are claimed for terminal finalization, including after restart", () => {
  const { database, store } = fixture();
  try {
    for (let i = 0; i < 6; i++) {
      const task = store.claim()!;
      assert.equal(task.exhausted, false);
      assert.equal(store.claim(), undefined);
      store.transition(
        viewer,
        task.conversationId,
        task.requestId,
        "queued",
        task.leaseToken,
      );
    }
    const final = new ChatContinuationStore(database).claim()!;
    assert.equal(final.exhausted, true);
    // A failed result-store write retries finalization, never model/tool execution.
    store.transition(
      viewer,
      final.conversationId,
      final.requestId,
      "finalizing",
      final.leaseToken,
    );
    assert.equal(
      store.claim(),
      undefined,
      "Finalization retries respect storage backoff",
    );
    database.prepare("UPDATE chat_continuations SET lease_until=0").run();
    const retry = store.claim()!;
    assert.equal(retry.exhausted, true);
    store.transition(
      viewer,
      retry.conversationId,
      retry.requestId,
      "failed",
      retry.leaseToken,
    );
    assert.equal(store.claim(), undefined);
  } finally {
    database.close();
  }
});
test("an expired worker cannot overwrite or finish the newer continuation claim", () => {
  const { database, store } = fixture();
  try {
    const old = store.claim()!;
    database.prepare("UPDATE chat_continuations SET lease_until=0").run();
    const current = store.claim()!;
    assert.notEqual(old.leaseToken, current.leaseToken);
    old.finalError = "stale";
    store.save(old);
    assert.equal(
      store.transition(
        viewer,
        old.conversationId,
        old.requestId,
        "done",
        old.leaseToken,
      ),
      0,
    );
    assert.equal(
      store.status(viewer, current.conversationId)?.status,
      "processing",
    );
    assert.ok(
      !String(
        database.prepare("SELECT payload FROM chat_continuations").get()!
          .payload,
      ).includes("stale"),
    );
    store.transition(
      viewer,
      current.conversationId,
      current.requestId,
      "cancelled",
    );
    store.save(current);
    assert.equal(store.claim(), undefined);
  } finally {
    database.close();
  }
});

test("conversation finalization requires the current continuation lease", () => {
  const { database, store } = fixture();
  try {
    const old = store.claim()!;
    assert.equal(store.owns(old), true);
    database.prepare("UPDATE chat_continuations SET lease_until=0").run();
    assert.equal(store.owns(old), false);
    const current = store.claim()!;
    assert.equal(store.owns(current), true);
    assert.equal(store.owns(old), false);
  } finally {
    database.close();
  }
});
