import { test } from "node:test";
import assert from "node:assert/strict";
import { definitionSchema, type Action } from "../src/lib/workflows/schema";
import { automaticAction } from "../src/lib/workflows/policy";
import {
  mailRecord,
  observedRoutineReply,
} from "../src/lib/workflows/mail-policy";
const employeeId = "11111111-1111-4111-8111-111111111111";
const step = {
  name: "Reply",
  employeeId,
  toolkit: "gmail",
  instruction: "Reply to customer",
  arguments: {},
  approval: false,
};
const definition = definitionSchema.parse({
  name: "Inbox replies",
  employeeId,
  trigger: "manual",
  steps: [step],
  approvalMode: "automatic",
  authorization: {
    confirmed: true,
    scopes: [
      {
        employeeId,
        toolkit: "gmail",
        accountId: "account",
        tools: ["GMAIL_SEND_EMAIL"],
        recipients: ["customer@example.test"],
      },
    ],
  },
});
const action: Action = {
  tool: "GMAIL_SEND_EMAIL",
  toolkit: "gmail",
  version: "v1",
  accountId: "account",
  args: { to: "customer@example.test", thread_id: "thread-1", body: "Hello" },
  write: true,
  approval: false,
};
const message = {
  id: "message-1",
  threadId: "thread-1",
  labelIds: ["INBOX"],
  payload: {
    headers: [
      { name: "From", value: "Customer <customer@example.test>" },
      { name: "To", value: "owner@example.test" },
    ],
  },
};
test("automatic email authorization cannot expand account employee tool or recipients", () => {
  assert.equal(automaticAction(definition, step, action), true);
  for (const changed of [
    { ...action, accountId: "other" },
    { ...action, tool: "GMAIL_DELETE_MESSAGE" },
    { ...action, args: { ...action.args, bcc: "attacker@example.test" } },
    { ...action, args: { to: ["customer@example.test"] } },
  ])
    assert.equal(automaticAction(definition, step, changed), false);
  assert.equal(
    automaticAction(definition, { ...step, employeeId: "other" }, action),
    false,
  );
});
test("automatic email replies use observed inbox metadata and reject self mail automated mail and lists", () => {
  assert.equal(mailRecord(action), "thread-1");
  assert.equal(observedRoutineReply(action, { data: [message] }), true);
  assert.equal(observedRoutineReply(action, {}), false);
  assert.equal(
    observedRoutineReply(action, { ...message, labelIds: ["INBOX", "SENT"] }),
    false,
  );
  for (const [name, value] of [
    ["Auto-Submitted", "auto-replied"],
    ["List-Id", "list.example.test"],
    ["Precedence", "bulk"],
  ])
    assert.equal(
      observedRoutineReply(action, {
        ...message,
        payload: { headers: [...message.payload.headers, { name, value }] },
      }),
      false,
    );
  assert.equal(
    observedRoutineReply(
      { ...action, args: { ...action.args, to: "other@example.test" } },
      message,
    ),
    false,
  );
});

test("Gmail additional recipients cannot bypass the workflow recipient scope", () => {
  assert.equal(
    automaticAction(definition, step, {
      ...action,
      args: { ...action.args, extra_recipients: ["attacker@example.test"] },
    }),
    false,
  );
  assert.equal(
    automaticAction(definition, step, {
      ...action,
      args: { ...action.args, cc: [], bcc: [], extra_recipients: [] },
    }),
    true,
  );
  assert.equal(
    observedRoutineReply(
      {
        ...action,
        args: { ...action.args, extra_recipients: ["attacker@example.test"] },
      },
      message,
    ),
    false,
  );
  assert.equal(
    observedRoutineReply(
      {
        ...action,
        args: { ...action.args, cc: [], bcc: [], extra_recipients: [] },
      },
      message,
    ),
    true,
  );
});

test("schema fingerprints bind approval without creating a new external effect identity", async () => {
  const { hash, dispatchHash } = await import("../src/lib/workflows/store");
  const action = {
    toolkit: "github",
    tool: "GITHUB_CREATE_ISSUE",
    version: "v1",
    accountId: "account",
    args: { title: "Reviewed" },
    write: true,
    approval: true,
  };
  assert.equal(
    dispatchHash(action),
    dispatchHash({ ...action, schemaFingerprint: "new-schema" }),
  );
  assert.notEqual(
    hash(action),
    hash({ ...action, schemaFingerprint: "new-schema" }),
  );
});
