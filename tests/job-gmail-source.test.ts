import { test } from "node:test";
import assert from "node:assert/strict";
import {
  gmailEvent,
  prerequisite,
  normalizeGmailRead,
  gradeFrom,
  validateSourceReply,
} from "../src/lib/jobs/gmail-source";
import { gmailReplyEvidence } from "../src/lib/workflows/evidence";
import { jobDefinition } from "../src/lib/jobs/definition";
import { jobInput, type Job, type JobStep } from "../src/lib/jobs/schema";
import type { Action } from "../src/lib/workflows/schema";
const source = {
  id: "m1",
  threadId: "t1",
  sender: "infusion201@gmail.com",
  subject: "Exam",
  payload: {
    mimeType: "text/plain",
    body: { data: Buffer.from("Exam grade: 85%").toString("base64url") },
  },
};
const action: Action = {
  tool: "GMAIL_REPLY_TO_THREAD",
  toolkit: "gmail",
  version: "v1",
  accountId: "account",
  write: true,
  approval: true,
  args: {
    message_id: "m1",
    thread_id: "t1",
    recipient_email: "infusion201@gmail.com",
    message_body: "Congratulations on 85%!",
  },
};
const input = jobInput.parse({
  objective:
    "Check emails from infusion201@gmail.com and reply based on grades above or below 80%.",
  employeeId: "30000000-0000-4000-8000-000000000001",
  key: "40000000-0000-4000-8000-000000000001",
});
const job = {
  employee_id: input.employeeId,
  objective: input.objective,
  input: { gmailSource: gmailEvent(source, "account", "event:1") },
  definition: jobDefinition(input, [
    { toolkit: "gmail", accountId: "account", name: "Gmail" },
  ]),
} as Job;
function receipt(data: unknown = source, accountId = "account"): JobStep {
  return {
    position: 0,
    status: "completed",
    action: {
      ...action,
      accountId,
      tool: "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
      write: false,
    },
    output: normalizeGmailRead({
      successful: true,
      data,
      logId: "provider-log",
    }) as JobStep["output"],
  };
}
test("verified trigger persists identity and bounded preview without granting read evidence", () => {
  const event = gmailEvent(source, "account", "event:1");
  assert.equal(event.messageId, "m1");
  assert.equal(event.eventId, "event:1");
  assert.equal(event.bodyPreview, "Exam grade: 85%");
  assert.ok(gmailReplyEvidence(action, []).error);
  assert.equal(
    prerequisite(job, [])?.tool,
    "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
  );
  assert.deepEqual(prerequisite(job, [])?.arguments, {
    message_id: "m1",
    format: "full",
    user_id: "me",
  });
});
test("full provider receipt and decoded grade enable exact-source reply", () => {
  const saved = receipt();
  assert.equal(saved.output?.logId, "provider-log");
  assert.equal(prerequisite(job, [saved]), undefined);
  const verified = gmailReplyEvidence(action, [saved]).source!;
  assert.equal(gradeFrom(verified.data), 85);
  assert.doesNotThrow(() => validateSourceReply(job, action, verified.data));
  assert.throws(
    () =>
      validateSourceReply(
        job,
        {
          ...action,
          args: { ...action.args, message_body: "Congratulations on 95%!" },
        },
        verified.data,
      ),
    /reply grade/,
  );
});
test("wrong account, missing content and failed fetch never authorize replies", () => {
  assert.ok(gmailReplyEvidence(action, [receipt(source, "other")]).error);
  assert.ok(
    gmailReplyEvidence(action, [
      receipt({ id: "m1", threadId: "t1", snippet: "85%" }),
    ]).error,
  );
  const read = prerequisite(job, [])!;
  const failures: JobStep[] = [0, 1].map((position) => ({
    position,
    status: "failed",
    step: read,
    error: "Tool timeout",
  }));
  assert.throws(
    () => prerequisite(job, failures),
    /retrieval did not establish/,
  );
  assert.throws(
    () =>
      prerequisite(
        {
          ...job,
          input: { gmailSource: { ...gmailEvent(source, "other", "e") } },
        },
        [],
      ),
    /different connected account/,
  );
});
test("unrelated email and mismatched event source are rejected", () => {
  assert.throws(
    () =>
      validateSourceReply(job, action, {
        ...source,
        sender: "other@example.com",
      }),
    /does not match/,
  );
  assert.throws(
    () =>
      prerequisite(job, [], {
        ...action,
        args: { message_id: "invented", thread_id: "t1" },
      }),
    /triggering message/,
  );
});
test("thread-only event fetches actual thread and ambiguity requires source message selection", () => {
  const threadJob = {
    ...job,
    input: { gmailSource: { threadId: "t1", accountId: "account" } },
  };
  assert.equal(
    prerequisite(threadJob, [])?.tool,
    "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
  );
  const saved = receipt({ messages: [source, { ...source, id: "m2" }] });
  assert.match(
    gmailReplyEvidence({ ...action, args: { thread_id: "t1" } }, [saved])
      .error!,
    /multiple/,
  );
});
test("grade extraction rejects missing, conflicting and quoted grades; equality meets threshold", () => {
  assert.equal(gradeFrom({ messageText: "No score" }), undefined);
  assert.equal(gradeFrom({ messageText: "85% or 95%" }), undefined);
  assert.equal(gradeFrom({ messageText: "80%\nOn Monday wrote:\n95%" }), 80);
  const verified = { ...source, messageText: "80%" };
  assert.doesNotThrow(() =>
    validateSourceReply(
      job,
      {
        ...action,
        args: { ...action.args, message_body: "Congratulations on 80%!" },
      },
      verified,
    ),
  );
  assert.throws(
    () =>
      validateSourceReply(
        job,
        {
          ...action,
          args: {
            ...action.args,
            message_body: "You failed with 80%, below 80%.",
          },
        },
        verified,
      ),
    /threshold/,
  );
});

test("successful empty receipt cannot loop after Postgres reorders JSON argument keys", () => {
  const read = prerequisite(job, [])!;
  const saved: JobStep = {
    position: 0,
    status: "completed",
    step: {
      ...read,
      arguments: { format: "full", user_id: "me", message_id: "m1" },
    },
    action: { ...action, write: false },
    output: { successful: true, data: {} },
  };
  assert.throws(
    () => prerequisite(job, [saved]),
    /retrieval did not establish/,
  );
});

test("thread-only source is identified by verified sender without using another participant's content", async () => {
  const { verifiedSource } = await import("../src/lib/jobs/gmail-source");
  const threadJob = {
    ...job,
    input: {
      gmailSource: {
        threadId: "t1",
        sender: "infusion201@gmail.com",
        subject: "Exam",
        accountId: "account",
      },
    },
  };
  const saved = receipt({
    messages: [source, { ...source, id: "m2", sender: "owner@example.test" }],
  });
  const reply = { ...action, args: { thread_id: "t1" } };
  assert.equal(
    verifiedSource(threadJob, reply, [saved]).source?.messageId,
    "m1",
  );
  assert.equal(prerequisite(threadJob, [saved]), undefined);
});
