import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeToolResult } from "../src/lib/tool-result";
const encoded = (s: string) => Buffer.from(s).toString("base64url");
test("nested Composio JSON and multipart Gmail messages extract verified fields", () => {
  const result = normalizeToolResult({
    data: JSON.stringify({
      messages: [
        {
          id: "18abc",
          internalDate: "1793059200000",
          labelIds: ["INBOX", "UNREAD"],
          snippet: "Preview",
          payload: {
            headers: [
              { name: "From", value: '"Taylor Jones" <taylor@example.com>' },
              { name: "Subject", value: "Meeting" },
            ],
            mimeType: "multipart/mixed",
            parts: [
              {
                mimeType: "multipart/alternative",
                parts: [
                  {
                    mimeType: "text/plain",
                    body: { data: encoded("Hello\nComplete body") },
                  },
                  {
                    mimeType: "text/html",
                    body: { data: encoded("<p>Duplicate</p>") },
                  },
                ],
              },
              {
                filename: "secret.txt",
                mimeType: "text/plain",
                body: { data: encoded("Attachment secret") },
              },
            ],
          },
        },
      ],
    }),
  });
  assert.equal(result.items.length, 1);
  const item = result.items[0];
  assert.equal(item.title, "Meeting");
  assert.equal(item.email?.senderName, "Taylor Jones");
  assert.equal(item.email?.senderEmail, "taylor@example.com");
  assert.equal(item.email?.body, "Hello\nComplete body");
  assert.equal(item.email?.unread, true);
  assert.ok(item.email?.receivedAt);
  assert.ok(!item.fields.some((f) => f.value.includes("headers")));
});
test("HTML-only mail is inert text and missing values stay unknown", () => {
  const item = normalizeToolResult({
    messages: [
      {
        payload: {
          headers: [],
          mimeType: "text/html",
          body: {
            data: encoded(
              '<script>evil()</script><style>bad</style><p>Hello &amp; welcome</p><img src="https://tracker.example"><iframe src="https://evil">unsafe</iframe>',
            ),
          },
        },
      },
    ],
  }).items[0];
  assert.equal(item.title, "(No subject)");
  assert.equal(item.email?.body, "Hello & welcome");
  assert.equal(item.email?.unread, undefined);
  assert.equal(item.email?.senderEmail, undefined);
  assert.equal(item.url, undefined);
});
test("multiple emails, explicit read status and malformed bodies", () => {
  const items = normalizeToolResult({
    messages: [
      {
        subject: "One",
        labelIds: [],
        payload: { mimeType: "text/plain", body: { data: "!!!" } },
      },
      {
        messageText: "Second complete message",
        sender: "sender@example.com",
        messageId: "real-id",
      },
    ],
  }).items;
  assert.equal(items.length, 2);
  assert.equal(items[0].email?.unread, false);
  assert.equal(items[0].email?.body, "");
  assert.equal(items[1].email?.body, "Second complete message");
});
test("unknown integration nested objects never stringify into fields", () => {
  const result = normalizeToolResult({
    name: "Record",
    metadata: { nested: { secret: "internal" } },
  });
  assert.ok(!result.items[0].fields.some((f) => f.value.includes("{")));
});

import { readableIntegrationText } from "../src/components/markdown-message";
test("integration prose suppresses fenced, inline and streaming JSON", () => {
  assert.equal(
    readableIntegrationText('Found results.\n```json\n{"headers": []}\n```'),
    "Found results.",
  );
  assert.equal(
    readableIntegrationText('Done {"payload":{"secret":1}} safely.'),
    "Done  safely.",
  );
  assert.equal(
    readableIntegrationText('Results {"data": [{"body":'),
    "Results",
  );
});

import { requiresMailConfirmation } from "../src/lib/tool-approval";
test("outgoing Gmail always requires confirmation regardless of allow mode", () => {
  for (const tool of [
    "GMAIL_SEND_EMAIL",
    "GMAIL_REPLY_TO_THREAD",
    "GMAIL_SEND_DRAFT",
  ])
    assert.equal(requiresMailConfirmation(tool), true);
  assert.equal(requiresMailConfirmation("GMAIL_FETCH_EMAILS"), false);
});

test("stored Composio fetch format produces one email without duplicate preview or pagination", () => {
  const result = normalizeToolResult({
    messages: [
      {
        attachmentList: [],
        display_url: "https://mail.google.com/mail/u/0/#inbox/18abc",
        labelIds: ["INBOX", "UNREAD"],
        messageId: "18abc",
        messageText: "Complete original email",
        messageTimestamp: "2026-10-25T10:00:00Z",
        preview: { body: "Duplicate preview", subject: "Duplicate subject" },
        sender: "Taylor <taylor@example.com>",
        subject: "Actual subject",
        threadId: "18abc",
        to: "team@example.com",
      },
    ],
    nextPageToken: "private-token",
    resultSizeEstimate: 1,
  });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].email?.body, "Complete original email");
  assert.equal(result.items[0].email?.receivedAt, "2026-10-25T10:00:00.000Z");
  assert.ok(!JSON.stringify(result).includes("Duplicate"));
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UniversalToolResult } from "../src/components/universal-tool-result";
test("email card renders readable metadata and permitted reply entry without raw provider fields", () => {
  const result = normalizeToolResult({
    messages: [
      {
        messageId: "18abc",
        subject: "Meeting",
        sender: "Taylor <taylor@example.com>",
        messageText: "Readable message",
        labelIds: ["UNREAD"],
      },
    ],
  });
  const html = renderToStaticMarkup(
    createElement(UniversalToolResult, {
      receipt: {
        tool: "GMAIL_FETCH_EMAILS",
        name: "Fetch",
        toolkit: "gmail",
        successful: true,
        at: "2026-10-25",
        preview: '{"raw":true}',
        result,
      },
      onReply: () => {},
    }),
  );
  for (const expected of [
    "Meeting",
    "Taylor",
    "taylor@example.com",
    "Unread",
    "Read email",
    "Open in Gmail",
    "Reply",
  ])
    assert.ok(html.includes(expected));
  for (const hidden of ["labelIds", "messageText", "&quot;raw&quot;"])
    assert.ok(!html.includes(hidden));
});
