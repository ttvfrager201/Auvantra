import { test } from "node:test";
import assert from "node:assert/strict";
import { consumeChatStream } from "../src/lib/chat-stream";
import { createChatResponse } from "../src/lib/chat-response";
import { registerChatTurn, cancelChatTurn } from "../src/lib/chat-cancellation";
const encoder = new TextEncoder();

test("a done event completes chat even when the transport remains open", async () => {
  let cancelled = false;
  const events: unknown[] = [];
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(
        encoder.encode('{"type":"delta","text":"Hello"}\n{"type":"done"}'),
      );
    },
    cancel() {
      cancelled = true;
    },
  });
  // Also exercise a final event without a newline by ending the body.
  const closed = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(encoder.encode('{"type":"done"}'));
      c.close();
    },
  });
  await consumeChatStream(closed, new AbortController().signal, () => {});
  const open = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(
        encoder.encode('{"type":"delta","text":"Hello"}\n{"type":"done"}\n'),
      );
    },
    cancel() {
      cancelled = true;
    },
  });
  await consumeChatStream(open, new AbortController().signal, (e) =>
    events.push(e),
  );
  assert.deepEqual(events, [{ type: "delta", text: "Hello" }]);
  assert.equal(cancelled, true);
  await body.cancel();
});

test("stopping a stalled stream aborts its reader instead of waiting for another token", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
    },
  });
  const consumed = consumeChatStream(body, controller.signal, () => {});
  controller.abort(new DOMException("Response stopped.", "AbortError"));
  await assert.rejects(consumed, /Response stopped/);
  assert.equal(cancelled, true);
});

test("the server flushes progress, propagates Stop and recovers its partial reply", async () => {
  const request = new AbortController();
  let workerSignal: AbortSignal | undefined;
  let recovered: unknown;
  let closed!: () => void;
  const finished = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const response = createChatResponse({
    requestSignal: request.signal,
    deadline: new AbortController().signal,
    run: async (signal, emit) => {
      workerSignal = signal;
      emit({ type: "delta", text: "Partial reply" });
      await new Promise(() => {});
    },
    recover: async (interrupted) => {
      recovered = interrupted;
    },
    onClose: closed,
  });
  const reader = response.body!.getReader();
  assert.match(
    new TextDecoder().decode((await reader.read()).value),
    /Preparing your response/,
  );
  await reader.read();
  await reader.cancel();
  await finished;
  assert.equal(workerSignal?.aborted, true);
  assert.deepEqual(recovered, {
    stopped: true,
    partial: { text: "Partial reply", apps: [], receipts: [] },
  });
});

test("a stalled provider produces a timeout error before database cleanup finishes", async () => {
  const deadline = new AbortController();
  let finishCleanup!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    finishCleanup = resolve;
  });
  const response = createChatResponse({
    requestSignal: new AbortController().signal,
    deadline: deadline.signal,
    run: async () => {
      await new Promise(() => {});
    },
    recover: () => cleanup,
  });
  const reader = response.body!.getReader();
  await reader.read();
  deadline.abort(new DOMException("Response timed out", "TimeoutError"));
  const error = JSON.parse(
    new TextDecoder().decode((await reader.read()).value),
  );
  assert.equal(error.type, "error");
  assert.match(error.error, /timed out/);
  finishCleanup();
  assert.equal((await reader.read()).done, true);
});

test("Stop is scoped to the exact customer and request and prevents a late request from starting", async () => {
  const identity = {
    orgId: "org",
    userId: "customer",
    conversationId: "chat",
    requestId: "first",
  };
  const first = registerChatTurn(identity);
  const other = registerChatTurn({ ...identity, requestId: "second" });
  const customer = registerChatTurn({ ...identity, userId: "someone-else" });
  const finished = cancelChatTurn(identity);
  assert.equal(first.signal.aborted, true);
  assert.equal(other.signal.aborted, false);
  assert.equal(customer.signal.aborted, false);
  first.release();
  await finished;
  cancelChatTurn({ ...identity, requestId: "late" });
  const late = registerChatTurn({ ...identity, requestId: "late" });
  assert.equal(late.signal.aborted, true);
  late.release();
  other.release();
  customer.release();
});

test("HTTP safety deadline hands a saved checkpoint to continuation instead of reporting a retry error", async () => {
  const deadline = new AbortController();
  let recovered = false;
  const response = createChatResponse({
    requestSignal: new AbortController().signal,
    deadline: deadline.signal,
    run: async () => {
      deadline.abort(
        new DOMException("50-second safety boundary", "TimeoutError"),
      );
      await new Promise(() => {});
    },
    handoff: (emit) => {
      emit({ type: "continuation", requestId: "saved-request" });
      emit({ type: "done" });
      return true;
    },
    recover: async () => {
      recovered = true;
    },
  });
  const events: unknown[] = [];
  await consumeChatStream(response.body!, AbortSignal.timeout(1000), (e) =>
    events.push(e),
  );
  assert.ok(
    events.some((e) => (e as { type: string }).type === "continuation"),
  );
  assert.equal(recovered, false);
});
