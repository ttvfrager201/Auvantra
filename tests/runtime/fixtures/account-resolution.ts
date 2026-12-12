import assert from "node:assert/strict";
import {
  clearMockAccessibleOrganizations,
  registerMockAccessibleOrganizations,
  resolveAndBindAccountIdentifiers,
} from "../../../src/lib/account-identifier-resolver";
import { prepare, type Services } from "../../../src/lib/runtime/dispatch";
import type { Lease } from "../../../src/lib/runtime/store";
import type { CatalogTool } from "../../../src/lib/runtime/validator";

// The legacy resolver imports server-only. This process runs it under the React
// server condition with an account that can only return the scripted identity.
async function main() {
  const account = "test-account";
  registerMockAccessibleOrganizations(account, [
    { organization_id: "verified-id", is_default_org: true },
  ]);
  try {
    const services: Services = {
      resolveIdentifiers: resolveAndBindAccountIdentifiers,
      async authority() {
        throw new Error("Unexpected admission");
      },
      provider: {
        async execute() {
          throw new Error("Unexpected provider call");
        },
      },
    };
    const tool: CatalogTool = {
      toolkit: "zoho_books",
      tool: "TEST_READ",
      version: "1",
      schema: {
        type: "object",
        properties: { organization_id: { type: "string" } },
      },
      output_schema: {},
      effect_hints: ["readOnlyHint"],
      scope: "books.read",
      cost_micros: 0,
      concurrency: 1,
    };
    const args = await prepare(
      services,
      { org_id: "fixture-org" } as Lease,
      "fixture-user",
      { ...tool, account, args: { organization_id: "unverified" } },
      {},
      tool,
      1000,
    );
    assert.deepEqual(args, { organization_id: "verified-id" });
  } finally {
    clearMockAccessibleOrganizations(account);
  }
}
void main().catch(() => {
  process.exitCode = 1;
});
