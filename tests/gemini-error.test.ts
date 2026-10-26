import { test } from "node:test";
import assert from "node:assert/strict";
import { geminiError } from "../src/lib/gemini-error";
import { AppError } from "../src/lib/security";
test("Gemini errors identify model access, credentials, configuration, quotas and timeouts without leaking provider details", () => {
  for (const [status, text] of [
    [404, "model is unavailable"],
    [401, "rejected access"],
    [403, "rejected access"],
    [400, "request configuration"],
    [429, "limit was reached"],
    [503, "high demand"],
  ] as const) {
    const result = geminiError({ status, message: "secret provider response" });
    assert.ok(result.message.includes(text));
    assert.ok(!result.message.includes("secret"));
  }
  assert.equal(
    geminiError(new Error("This operation was aborted")).status,
    504,
  );
  const safe = new AppError("Could not save reply.", 503);
  assert.equal(geminiError(safe), safe);
  assert.equal(geminiError(new Error("secret URL")).status, 502);
});
