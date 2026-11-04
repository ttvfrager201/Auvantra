import { test } from "node:test";
import assert from "node:assert/strict";
import { authorizedCatalog } from "../src/lib/capability-catalog";
import { chatToolCache } from "../src/lib/chat-tool-cache";

test("authorized catalogs share metadata only within the exact account permission scope", async () => {
  const calls: unknown[] = [];
  const load = async (query: unknown) => {
    calls.push(query);
    return [
      { slug: "CRM_READ", name: "Read", toolkit: { slug: "crm" } },
      { slug: "OTHER_READ", name: "Read", toolkit: { slug: "other" } },
    ];
  };
  const access = {
    scope: chatToolCache.scope("tenant:user:employee:crm", "account:read:v1"),
    toolkit: "crm",
    authConfigIds: ["auth-1"],
  };
  const first = await authorizedCatalog(access, load);
  first[0].name = "mutated";
  const cached = await authorizedCatalog(access, load);
  assert.equal(cached[0].name, "Read");
  assert.equal(cached.length, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { authConfigIds: ["auth-1"], limit: 1000 });
  await authorizedCatalog(
    {
      ...access,
      scope: chatToolCache.scope("tenant:user:employee:crm", "account:ask:v2"),
    },
    load,
  );
  assert.equal(calls.length, 2);
  await authorizedCatalog({ ...access, scope: "other-tenant" }, load);
  assert.equal(calls.length, 3);
  await assert.rejects(
    () => authorizedCatalog({ ...access, authConfigIds: [] }, load),
    /authorized tool configuration/,
  );
  assert.equal(calls.length, 3);
});
