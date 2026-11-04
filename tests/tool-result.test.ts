import { test } from "node:test";
import { toolResultPayload } from "../src/lib/app-tool-result";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  normalizeToolResult,
  safeExternalUrl,
  normalizedResultSchema,
} from "../src/lib/tool-result";
import { MarkdownMessage } from "../src/components/markdown-message";
import { UniversalToolResult } from "../src/components/universal-tool-result";
import {
  encodeAssistantContent,
  decodeAssistantContent,
  type ChatReceipt,
} from "../src/lib/chat-apps";
import {
  needsToolApproval,
  signToolApproval,
  verifyToolApproval,
} from "../src/lib/tool-approval";

test("normalizes provider envelopes and genuine file metadata without inventing links", () => {
  const result = normalizeToolResult({
    data: {
      files: [
        {
          name: "report.pdf",
          mimeType: "application/pdf",
          modifiedTime: "2026-10-25",
          webViewLink: "https://drive.google.com/file/d/123",
        },
      ],
    },
  });
  assert.equal(result.items[0].kind, "resource");
  assert.equal(result.items[0].title, "report.pdf");
  assert.equal(result.items[0].url, "https://drive.google.com/file/d/123");
  assert.equal(
    normalizeToolResult({ files: [{ name: "No link", id: "123" }] }).items[0]
      .url,
    undefined,
  );
});
test("classifies messages, tasks, repositories, metrics and unknown records by shape", () => {
  for (const [input, kind] of [
    [
      {
        messages: [
          { subject: "Hello", from: "client@example.com", snippet: "Preview" },
        ],
      },
      "message",
    ],
    [
      {
        tasks: [{ name: "Ship", assignee: { name: "Alex" }, priority: "High" }],
      },
      "task",
    ],
    [
      {
        repositories: [
          { full_name: "org/repo", html_url: "https://github.com/org/repo" },
        ],
      },
      "resource",
    ],
    [{ views: 123, likes: 45 }, "metric"],
    [
      {
        employees: [
          { name: "Alex", department: "Ops", approval_status: "Pending" },
        ],
      },
      "record",
    ],
  ] as const)
    assert.equal(normalizeToolResult(input).items[0].kind, kind);
});
test("bounds malformed, deep, empty, scalar, cyclic and oversized results", () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  for (const input of [
    undefined,
    null,
    42,
    "hello",
    [],
    { items: [] },
    cyclic,
    Array.from({ length: 100 }, () => ({ name: "x".repeat(20000) })),
  ]) {
    const result = normalizeToolResult(input);
    assert.ok(normalizedResultSchema.safeParse(result).success);
    assert.ok(result.items.length <= 25);
  }
});
test("rejects active content and credential URLs", () => {
  for (const url of [
    "javascript:alert(1)",
    "data:text/html,evil",
    "//example.com",
    "https://a:b@example.com",
    "https://example.com/\nfoo",
  ])
    assert.equal(safeExternalUrl(url), undefined);
  assert.ok(safeExternalUrl("https://example.com/a?b=c"));
});
test("Markdown renders GFM, safe links and code without executing untrusted HTML", () => {
  const html = renderToStaticMarkup(
    createElement(MarkdownMessage, {
      text: "# Heading\n\n**Bold** [File](https://example.com/file)\n\nhttps://example.com/very-long-url\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst a = 1;\n```\n\n<script>alert(1)</script>\n\n[bad](javascript:alert%281%29)",
    }),
  );
  for (const tag of [
    "<h1>",
    "<strong>",
    "<table>",
    "<pre>",
    "noopener noreferrer",
  ])
    assert.ok(html.includes(tag), tag);
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(!html.includes(">https://example.com/very-long-url<"));
});
test("structured receipts survive history and render interactive verified links", () => {
  const receipt: ChatReceipt = {
    tool: "ANY_GET",
    name: "Get files",
    toolkit: "new-app",
    successful: true,
    at: "2026-10-25T00:00:00Z",
    logId: "log_private_diagnostic",
    preview: '{"privateDiagnostic":"raw response"}',
    result: normalizeToolResult({
      files: [
        {
          name: "Actual file",
          webViewLink: "https://example.com/file",
          mimeType: "text/plain",
        },
      ],
    }),
  };
  const decoded = decodeAssistantContent(
    encodeAssistantContent("Found it.", [], [receipt]),
  );
  assert.deepEqual(decoded.receipts, [receipt]);
  const html = renderToStaticMarkup(
    createElement(UniversalToolResult, { receipt }),
  );
  assert.ok(html.includes("Actual file"));
  assert.ok(html.includes('href="https://example.com/file"'));
  for (const diagnostic of [
    receipt.tool,
    receipt.logId!,
    receipt.preview,
    "Receipt:",
    "Get files",
  ])
    assert.ok(!html.includes(diagnostic), diagnostic);
});
test("approval tokens bind exact parameters, identity, expiry and reject tampering", () => {
  const before = process.env.COMPOSIO_API_KEY;
  process.env.COMPOSIO_API_KEY = "test-secret";
  try {
    const proposal = {
      accountId: "account-1",
      org: "org",
      user: "user",
      conversationId: "123e4567-e89b-42d3-a456-426614174000",
      requestId: "123e4567-e89b-42d3-a456-426614174001",
      tool: "GMAIL_SEND_EMAIL",
      version: "20261025",
      args: { to: "client@example.com" },
      expires: Date.now() + 10000,
    };
    const token = signToolApproval(proposal);
    assert.deepEqual(
      verifyToolApproval(token, "org", "user").args,
      proposal.args,
    );
    assert.equal(
      verifyToolApproval(token, "org", "user").accountId,
      "account-1",
    );
    assert.throws(() => verifyToolApproval(token, "other", "user"));
    assert.throws(() => verifyToolApproval(token + "tamper", "org", "user"));
    assert.throws(() =>
      verifyToolApproval(
        signToolApproval({ ...proposal, expires: 0 }),
        "org",
        "user",
      ),
    );
    assert.equal(needsToolApproval("GMAIL_SEND_EMAIL"), true);
    assert.equal(needsToolApproval("UNKNOWN_RUN"), true);
    assert.equal(needsToolApproval("GDRIVE_LIST_FILES"), false);
  } finally {
    if (before === undefined) delete process.env.COMPOSIO_API_KEY;
    else process.env.COMPOSIO_API_KEY = before;
  }
});

test("normalizes real email headers and document rich text", () => {
  const email = normalizeToolResult({
    messages: [
      {
        id: "m1",
        payload: {
          headers: [
            { name: "Subject", value: "Proposal" },
            { name: "From", value: "client@example.com" },
          ],
        },
        snippet: "Please review",
      },
    ],
  }).items[0];
  assert.equal(email.title, "Proposal");
  assert.ok(email.fields.some((f) => f.value === "client@example.com"));
  const page = normalizeToolResult({
    results: [
      {
        id: "p1",
        properties: {
          Name: { type: "title", title: [{ plain_text: "Team wiki" }] },
        },
      },
    ],
  }).items[0];
  assert.equal(page.title, "Team wiki");
  assert.equal(normalizeToolResult({}).items.length, 0);
});
test("large saved results degrade explicitly within existing storage limits", () => {
  const receipts: ChatReceipt[] = Array.from({ length: 12 }, (_, i) => ({
    tool: `APP_GET_${i}`,
    name: "Get records",
    toolkit: "unknown",
    successful: true,
    at: "2026-10-25T00:00:00Z",
    preview: "",
    result: normalizeToolResult(
      Array.from({ length: 25 }, () => ({
        name: "Record",
        description: "a".repeat(600),
        value: "b".repeat(600),
      })),
    ),
  }));
  const saved = encodeAssistantContent("Found records.", [], receipts);
  assert.ok(saved.length <= 24000);
  const decoded = decodeAssistantContent(saved);
  assert.equal(decoded.receipts?.length, 12);
  assert.ok(
    decoded.receipts?.every(
      (r) => r.result?.notice || r.preview.includes("omitted"),
    ),
  );
});
test("ambiguous API tools and destructive compound read names require approval", () => {
  for (const slug of [
    "APP_GET_OR_CREATE",
    "APP_GET_API_REQUEST",
    "APP_QUERY",
    "APP_SUBMIT_PAYROLL",
    "APP_DELETE_RECORD",
    "APP_SEND_MESSAGE",
  ])
    assert.ok(needsToolApproval(slug), slug);
});

test("pagination metadata never becomes a Result card, including saved receipts", () => {
  const metadata = {
    incompleteSearch: false,
    kind: "drive#fileList",
    nextPageToken: "private_pagination_token",
  };
  const result = normalizeToolResult({
    ...metadata,
    files: [
      {
        name: "Document",
        mimeType: "application/pdf",
        webViewLink: "https://example.com/document",
      },
    ],
  });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].title, "Document");
  assert.equal(normalizeToolResult(metadata).items.length, 0);
  const receipt: ChatReceipt = {
    tool: "APP_LIST",
    name: "List",
    toolkit: "app",
    successful: true,
    at: "2026-10-25",
    preview: "",
    result: {
      version: 1,
      items: [
        {
          kind: "record",
          title: "Result",
          fields: [
            { label: "incomplete Search", value: "false" },
            { label: "kind", value: "drive#fileList" },
            { label: "next Page Token", value: "private_pagination_token" },
          ],
        },
      ],
    },
  };
  const html = renderToStaticMarkup(
    createElement(UniversalToolResult, { receipt }),
  );
  for (const text of [
    "private_pagination_token",
    "drive#fileList",
    "incomplete Search",
    ">Result<",
  ])
    assert.ok(!html.includes(text));
});

test("large Composio Gmail results retain structured readable email cards", () => {
  const payload = toolResultPayload({
    successful: true,
    data: {
      messages: Array.from({ length: 8 }, (_, i) => ({
        attachmentList: [],
        display_url: `https://mail.google.com/mail/u/0/#inbox/message${i}`,
        labelIds: ["UNREAD", "INBOX"],
        messageId: `message${i}`,
        messageText:
          "[owner/repo] Verify workflow run\r\n\r\n" +
          "Workflow details. ".repeat(1000),
        subject: `Workflow run ${i}`,
        sender: "notifications@example.com",
      })),
    },
  });
  assert.equal(payload.truncated, true);
  assert.ok(JSON.stringify(payload.data).length <= 18000);
  assert.ok(Array.isArray((payload.data as { messages: unknown[] }).messages));
  const result = normalizeToolResult(payload.data, {
    truncated: payload.truncated,
  });
  assert.equal(result.items.length, 8);
  assert.equal(result.items[0].kind, "message");
  assert.equal(result.items[0].title, "Workflow run 0");
  assert.equal(
    result.items[0].url,
    "https://mail.google.com/mail/u/0/#inbox/message0",
  );
  assert.equal(result.items[0].status, "Unread");
  assert.ok(result.notice);
  const receipt: ChatReceipt = {
    tool: "GMAIL_FETCH_EMAILS",
    name: "Fetch emails",
    toolkit: "gmail",
    successful: true,
    at: "2026-10-25",
    preview: "",
    result,
  };
  const html = renderToStaticMarkup(
    createElement(UniversalToolResult, { receipt }),
  );
  assert.ok(html.includes("Workflow run 0"));
  assert.ok(
    html.includes('href="https://mail.google.com/mail/u/0/#inbox/message0"'),
  );
  assert.ok(!html.includes('"messages":'));
  assert.ok(!html.includes(">Result<"));
});
test("legacy truncated previews are hidden rather than exposed or reconstructed", () => {
  const preview = '{"messages":[{"messageText":"partially retrieved';
  const normalized = normalizeToolResult({
    truncated: true,
    preview,
    message: "Request fewer records",
  });
  assert.equal(normalized.items.length, 0);
  assert.ok(normalized.notice?.includes("cut off"));
  const receipt: ChatReceipt = {
    tool: "GMAIL_FETCH",
    name: "Fetch emails",
    toolkit: "gmail",
    successful: true,
    at: "2026-10-25",
    preview: "",
    result: {
      version: 1,
      items: [
        {
          kind: "record",
          title: "Result",
          description: preview,
          fields: [
            { label: "truncated", value: "true" },
            { label: "preview", value: preview },
            { label: "message", value: "Request fewer records" },
          ],
        },
      ],
    },
  };
  const html = renderToStaticMarkup(
    createElement(UniversalToolResult, { receipt }),
  );
  assert.ok(!html.includes("partially retrieved"));
  assert.ok(!html.includes(">Result<"));
  assert.ok(html.includes("cut off"));
});
test("payload size reduction never shortens a verified URL", () => {
  const url = "https://example.com/" + "a".repeat(1000);
  const payload = toolResultPayload({
    successful: true,
    data: {
      files: Array.from({ length: 10 }, () => ({
        name: "File",
        webViewLink: url,
        description: "x".repeat(6000),
      })),
    },
  });
  const files = (payload.data as { files: { webViewLink: string }[] }).files;
  assert.ok(files.length > 0);
  assert.equal(files[0].webViewLink, url);
  assert.ok(JSON.stringify(payload.data).length <= 18000);
});

test("Monday boards retain verified clickable titles and hide internal fields", () => {
  const result = normalizeToolResult({
    boards: [
      {
        id: "internal-board-123",
        name: "Marketing",
        hierarchy_type: "classic",
        url: "https://example.monday.com/boards/123",
        updated_at: "2026-11-01T12:00:00Z",
      },
      { id: "456", name: "Sales" },
    ],
  });
  const html = renderToStaticMarkup(
    createElement(UniversalToolResult, {
      receipt: {
        tool: "MONDAY_LIST_BOARDS",
        name: "List boards",
        toolkit: "monday",
        successful: true,
        at: "2026-11-02T00:00:00Z",
        preview: "",
        result,
      },
    }),
  );
  assert.ok(html.includes('href="https://example.monday.com/boards/123"'));
  assert.ok(html.includes("Marketing"));
  assert.ok(!html.includes("internal-board-123"));
  assert.ok(!html.includes("classic"));
  assert.ok(html.includes("Technical details"));
});
