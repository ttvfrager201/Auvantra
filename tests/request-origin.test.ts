import { test } from "node:test";
import assert from "node:assert/strict";
import {
  trustedRequestOrigin,
  integrationCallbackUrl,
} from "../src/lib/request-origin";

const preview =
  "https://humble-space-happiness-7vwjqp7xpv96frvrp-3000.app.github.dev";
test("Composio callbacks prefer the configured public URL even if the proxy reports localhost", () => {
  assert.equal(
    integrationCallbackUrl("http://localhost:3000", preview),
    `${preview}/dashboard/integrations`,
  );
  assert.equal(
    integrationCallbackUrl(preview, "http://localhost:3000"),
    `${preview}/dashboard/integrations`,
  );
  assert.equal(
    integrationCallbackUrl(preview),
    `${preview}/dashboard/integrations`,
  );
  assert.equal(
    integrationCallbackUrl("http://localhost:3000"),
    "http://localhost:3000/dashboard/integrations",
  );
});
function request(origin?: string, site?: string) {
  const headers = new Headers();
  if (origin) headers.set("origin", origin);
  if (site) headers.set("sec-fetch-site", site);
  return new Request("http://localhost:3000/api/integrations", {
    method: "POST",
    headers,
  });
}
test("proxied same-origin browser requests use the public origin for callbacks", () => {
  assert.equal(
    trustedRequestOrigin(
      request(preview, "same-origin"),
      "http://localhost:3000",
    ),
    preview,
  );
});
test("direct and explicitly configured origins work without Fetch Metadata", () => {
  assert.equal(
    trustedRequestOrigin(request("http://localhost:3000")),
    "http://localhost:3000",
  );
  assert.equal(trustedRequestOrigin(request(preview), preview), preview);
});
test("untrusted, missing, malformed, and same-site foreign origins are rejected", () => {
  for (const req of [
    request(),
    request("null", "same-origin"),
    request("https://evil.example", "cross-site"),
    request(preview, "same-site"),
    request("https://evil.example/path", "same-origin"),
    request("javascript:alert(1)", "same-origin"),
  ])
    assert.equal(trustedRequestOrigin(req, "http://localhost:3000"), null);
});

test("approval accepts same-origin workspace proxy requests and normalized configured URLs", () => {
  const proxied = new Request("http://localhost:3000/api/chat/tool-approval", {
    method: "POST",
    headers: { origin: preview, "sec-fetch-site": "same-origin" },
  });
  assert.equal(trustedRequestOrigin(proxied, "http://localhost:3000"), preview);
  const configured = new Request(
    "http://localhost:3000/api/chat/tool-approval",
    {
      method: "POST",
      headers: { origin: preview },
    },
  );
  assert.equal(trustedRequestOrigin(configured, `${preview}/`), preview);
});

test("approval rejects foreign origins even when forwarded headers name the workspace", () => {
  for (const origin of ["https://evil.example", "null", ""]) {
    const req = new Request("http://localhost:3000/api/chat/tool-approval", {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "cross-site",
        "x-forwarded-host": new URL(preview).host,
        "x-forwarded-proto": "https",
      },
    });
    assert.equal(trustedRequestOrigin(req, preview), null);
  }
});
