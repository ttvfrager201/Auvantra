import { test } from "node:test";
import assert from "node:assert/strict";
import {
  gmailContentEvidence,
  completionEvidenceError,
} from "../src/lib/workflows/evidence";
import {
  confirmedToolResult,
  validateToolArguments,
  toolFailureMessage,
} from "../src/lib/workflows/tool-contract";
import { definitionSchema } from "../src/lib/workflows/schema";

const definition = definitionSchema.parse({
  name: "Grade replies",
  employeeId: "11111111-1111-4111-8111-111111111111",
  trigger: "manual",
  purpose: "Read grade emails and prepare a reply",
  steps: [
    {
      name: "Read",
      employeeId: "11111111-1111-4111-8111-111111111111",
      toolkit: "gmail",
      instruction: "Read actual email contents",
    },
  ],
});
const read = (data: unknown, successful = true) => ({
  action: { toolkit: "gmail", write: false },
  output: { successful, data },
});

test("Gmail IDs and snippets do not prove content retrieval; a full fetch resolves the same ID", () => {
  const search = read({
    messages: [{ id: "message-1", threadId: "thread-1", snippet: "Grade 95%" }],
  });
  assert.deepEqual(gmailContentEvidence([search]).missing, ["message-1"]);
  assert.match(completionEvidenceError(definition, [search])!, /not retrieved/);
  const fetch = read({
    messageId: "message-1",
    messageText: "Your exam grade is 95%.",
  });
  assert.deepEqual(gmailContentEvidence([search, fetch]).missing, []);
  assert.equal(completionEvidenceError(definition, [search, fetch]), undefined);
});

test("successful empty Gmail searches are evidence while failed or partial reads are not", () => {
  assert.equal(
    completionEvidenceError(definition, [
      read({ messages: [], resultSizeEstimate: 0 }),
    ]),
    undefined,
  );
  assert.match(
    completionEvidenceError(definition, [read({ messages: [] }, false)])!,
    /No app/,
  );
  assert.match(
    completionEvidenceError(definition, [
      {
        ...read({ messages: [] }),
        output: { successful: true, truncated: true },
      },
    ])!,
    /No app/,
  );
});

test("MIME body content counts, unrelated metadata and write receipts cannot supply source evidence", () => {
  const search = read({ messages: [{ id: "m1" }] });
  assert.deepEqual(
    gmailContentEvidence([search, read({ id: "m1", data: "metadata" })])
      .missing,
    ["m1"],
  );
  assert.deepEqual(
    gmailContentEvidence([
      search,
      read({ id: "m1", payload: { parts: [{ body: { data: "OTUl" } }] } }),
    ]).missing,
    [],
  );
  assert.deepEqual(
    gmailContentEvidence([
      search,
      {
        action: { toolkit: "gmail", write: true },
        output: { successful: true, data: { id: "m1", body: "invented" } },
      },
    ]).missing,
    ["m1"],
  );
});

test("tool argument validation rejects missing, mistyped and out-of-range inputs", () => {
  const schema = {
    type: "object",
    required: ["message_id"],
    properties: {
      message_id: { type: "string", minLength: 1 },
      max_results: { type: "integer", minimum: 1, maximum: 500 },
    },
    additionalProperties: false,
  };
  for (const args of [
    {},
    { message_id: "" },
    { message_id: 5 },
    { message_id: "m", max_results: 501 },
    { message_id: "m", secret: true },
  ])
    assert.throws(
      () => validateToolArguments(schema, args),
      /invalid app inputs/,
    );
  const args = { message_id: "m", max_results: 5 };
  validateToolArguments(schema, args);
  assert.deepEqual(args, { message_id: "m", max_results: 5 });
});

test("confirmed empty results succeed but nested provider failures and missing confirmations fail closed", () => {
  assert.equal(
    confirmedToolResult({ successful: true, data: { messages: [] } }),
    true,
  );
  for (const result of [
    { data: { id: "m" } },
    { successful: true, data: { success: false } },
    { successful: true, data: { error: "denied" } },
    { successful: false },
  ])
    assert.equal(confirmedToolResult(result), false);
  assert.match(
    toolFailureMessage({ error: "401 invalid_grant" }, "Gmail"),
    /Reconnect/,
  );
  assert.match(
    toolFailureMessage({ error: "insufficient_scope" }, "Gmail"),
    /permissions/,
  );
  assert.match(
    toolFailureMessage({ error: "429 rate limit" }, "Gmail"),
    /rate-limited/,
  );
  assert.doesNotMatch(
    toolFailureMessage({ error: "unknown" }, "Gmail"),
    /Reconnect/,
  );
});

test("one retrieved message authorizes only its own reply even when other search hits remain unread", async () => {
  const { gmailReplyEvidence } = await import("../src/lib/workflows/evidence");
  const { verifiedReads } = await import("../src/lib/workflows/receipts");
  const action = {
    tool: "GMAIL_REPLY_TO_THREAD",
    toolkit: "gmail",
    accountId: "account-1",
    version: "v1",
    args: { thread_id: "thread-1" },
    write: true,
    approval: true,
  };
  const search = {
    ...read({
      messages: [
        { id: "m1", threadId: "thread-1" },
        { id: "unread", threadId: "thread-2" },
      ],
    }),
    action: { toolkit: "gmail", accountId: "account-1", write: false },
  };
  const fetch = {
    ...read({
      messageId: "m1",
      threadId: "thread-1",
      messageText: "My exam grade is 65%",
    }),
    action: { toolkit: "gmail", accountId: "account-1", write: false },
  };
  assert.deepEqual(gmailContentEvidence([search, fetch]).missing, ["unread"]);
  assert.equal(
    gmailReplyEvidence(action, [search, fetch]).source?.messageId,
    "m1",
  );
  assert.match(
    gmailReplyEvidence({ ...action, args: { thread_id: "thread-2" } }, [
      search,
      fetch,
    ]).error!,
    /source email/,
  );
  assert.match(
    gmailReplyEvidence({ ...action, accountId: "other-account" }, [
      search,
      fetch,
    ]).error!,
    /selected account/,
  );
  assert.match(
    gmailReplyEvidence(
      { ...action, args: { message_id: "unread", thread_id: "thread-1" } },
      [search, fetch],
    ).error!,
    /source email/,
  );
  assert.match(
    gmailReplyEvidence({ ...action, args: {} }, [search, fetch]).error!,
    /no source/,
  );
  assert.match(
    gmailReplyEvidence(action, [search]).error!,
    /no successful saved content/,
  );
  assert.equal(
    verifiedReads(
      [
        {
          action: {
            toolkit: "slack",
            write: false,
            accountId: "slack-account",
          },
          output: {
            successful: true,
            data: { id: "s1", text: "Actual content" },
          },
        },
      ],
      "slack",
      "slack-account",
    ).length,
    1,
  );
});

test("display previews, sibling content, foreign invocation evidence and processing outputs cannot prove retrieval", async () => {
  const { gmailReplyEvidence } = await import("../src/lib/workflows/evidence");
  const action = {
    tool: "GMAIL_REPLY_TO_THREAD",
    toolkit: "gmail",
    accountId: "a1",
    version: "v1",
    args: { message_id: "m1" },
    write: true,
    approval: true,
  };
  const invocation = {
    toolkit: "gmail",
    accountId: "a1",
    tool: "READ",
    version: "v1",
    write: false,
  };
  for (const data of [
    { messageId: "m1", preview: { body: "Display only" } },
    {
      messageId: "m1",
      child: { messageId: "m2", messageText: "Other email content" },
    },
  ])
    assert.ok(
      gmailReplyEvidence(action, [
        { action: invocation, output: { successful: true, data } },
      ]).error,
    );
  const output = {
    successful: true,
    data: { messageId: "m1", messageText: "Body" },
    evidence: {
      integration: "gmail",
      accountId: "foreign",
      action: "READ",
      version: "v1",
      write: false,
      checkedAt: "2026-10-30",
    },
  };
  assert.ok(gmailReplyEvidence(action, [{ action: invocation, output }]).error);
  assert.ok(
    gmailReplyEvidence(action, [
      {
        output: {
          successful: true,
          data: { messageId: "m1", messageText: "Model invented data" },
        },
      },
    ]).error,
  );
});

test("approval binds source evidence while idempotency ignores changing evidence presentation", async () => {
  const { hash, dispatchHash } = await import("../src/lib/workflows/store");
  const action = {
    tool: "SLACK_POST_MESSAGE",
    toolkit: "slack",
    accountId: "a1",
    version: "v1",
    args: { channel: "c1", text: "Reply" },
    write: true,
    approval: true,
  };
  const withSource = {
    ...action,
    sources: [
      {
        position: 1,
        integration: "slack",
        accountId: "a1",
        resourceId: "s1",
        data: { text: "Source" },
      },
    ],
  };
  assert.notEqual(hash(action), hash(withSource));
  assert.equal(dispatchHash(action), dispatchHash(withSource));
  assert.equal(
    dispatchHash(withSource),
    dispatchHash({
      ...withSource,
      sources: [{ ...withSource.sources[0], position: 5 }],
    }),
  );
});

test("Composio argument preparation rejects guessed field names before a reviewed action can be saved", () => {
  const schema = {
    type: "object",
    properties: {
      thread_id: { type: "string" },
      message_body: { type: "string" },
    },
    required: ["thread_id"],
  };
  assert.throws(
    () =>
      validateToolArguments(schema, {
        thread_id: "t1",
        body: "This field would be ignored by the provider",
      }),
    /unrecognized.*body/,
  );
  validateToolArguments(schema, {
    thread_id: "t1",
    message_body: "The actual reply text",
  });
});

test("Reply recipient binding uses only the exact saved source and never overwrites explicit recipients", async () => {
  const { bindReplyRecipient } =
    await import("../src/lib/workflows/mail-policy");
  const action = {
    tool: "GMAIL_REPLY_TO_THREAD",
    toolkit: "gmail",
    accountId: "a1",
    version: "v1",
    args: { thread_id: "t1" } as Record<string, unknown>,
    write: true,
    approval: true,
  };
  const schema = { properties: { recipient_email: { type: "string" } } };
  const receipts = [
    {
      action: { toolkit: "gmail", accountId: "a1", write: false },
      output: {
        successful: true,
        data: {
          messageId: "m1",
          threadId: "t1",
          messageText: "My exam grade is 65%",
          sender: "Infusion201 <infusion201@gmail.com>",
        },
      },
    },
  ];
  bindReplyRecipient(action, schema, receipts);
  assert.equal(action.args.recipient_email, "infusion201@gmail.com");
  const other = { ...action, args: { thread_id: "other" } };
  bindReplyRecipient(other, schema, receipts);
  assert.equal(
    (other.args as Record<string, unknown>).recipient_email,
    undefined,
  );
  const explicit = {
    ...action,
    args: { thread_id: "t1", recipient_email: "explicit@example.test" },
  };
  bindReplyRecipient(explicit, schema, receipts);
  assert.equal(explicit.args.recipient_email, "explicit@example.test");
});
