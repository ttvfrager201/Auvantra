import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import {
  businessName,
  findMembership,
  provisionWorkspace,
  type Membership,
} from "../src/lib/supabase/workspace";
import { getServerSupabaseConfig } from "../src/lib/supabase/config";
import { db, ensureDemoWorkspace, readWorkspace } from "../src/lib/db";
process.env.AGENTOS_DATA_DIR = mkdtempSync(join(tmpdir(), "agentos-auth-"));
const user: User = {
  app_metadata: {},
  aud: "authenticated",
  created_at: new Date().toISOString(),
  id: randomUUID(),
  user_metadata: { name: "Jamie", business: "Brightside", role: "owner" },
};
function stub(
  options: {
    existing?: Membership;
    rpcError?: { code: string };
    lookupError?: boolean;
    afterRpc?: Membership;
  } = {},
) {
  let membership = options.existing;
  const calls: { name: string; args: unknown }[] = [];
  const query = {
    select() {
      return this;
    },
    eq() {
      return this;
    },
    limit() {
      return this;
    },
    async maybeSingle() {
      return {
        data: membership || null,
        error: options.lookupError ? { code: "unavailable" } : null,
      };
    },
  };
  return {
    calls,
    client: {
      from() {
        return query;
      },
      async rpc(name: string, args: unknown) {
        calls.push({ name, args });
        membership = options.afterRpc;
        return { error: options.rpcError || null };
      },
    } as unknown as SupabaseClient,
  };
}
test("existing membership is reused; metadata cannot promote a member", async () => {
  const s = stub({
    existing: { organization_id: randomUUID(), role: "member" },
  });
  assert.equal((await provisionWorkspace(s.client, user)).role, "member");
  assert.equal(s.calls.length, 0);
});
test("new workspace is created through user-scoped RPC without a client owner ID", async () => {
  const membership: Membership = {
    organization_id: randomUUID(),
    role: "owner",
  };
  const s = stub({ afterRpc: membership });
  assert.deepEqual(await provisionWorkspace(s.client, user), membership);
  assert.deepEqual(s.calls, [
    { name: "create_workspace", args: { workspace_name: "Brightside" } },
  ]);
});
test("concurrent provisioning reuses unique owner workspace", async () => {
  const membership: Membership = {
    organization_id: randomUUID(),
    role: "owner",
  };
  const s = stub({ rpcError: { code: "23505" }, afterRpc: membership });
  assert.deepEqual(await provisionWorkspace(s.client, user), membership);
});
test("database failures do not masquerade as an empty workspace", async () => {
  const s = stub({ lookupError: true });
  await assert.rejects(
    () => findMembership(s.client, user.id),
    /Could not load/,
  );
  assert.equal(s.calls.length, 0);
});
test("failed provisioning is visible and retryable", async () => {
  const s = stub({ rpcError: { code: "42501" } });
  await assert.rejects(
    () => provisionWorkspace(s.client, user),
    /workspace setup failed/,
  );
});
test("RPC success with missing membership is rejected", async () => {
  const s = stub();
  await assert.rejects(() => provisionWorkspace(s.client, user), /incomplete/);
});
test("invalid stored role is denied", async () => {
  const s = stub({
    existing: { organization_id: randomUUID(), role: "admin" as "owner" },
  });
  await assert.rejects(() => findMembership(s.client, user.id), /invalid/);
});
test("business metadata is bounded and never used as authorization", () => {
  assert.equal(
    businessName({ user_metadata: { business: 123 } }),
    "My business",
  );
  assert.equal(
    businessName({ user_metadata: { business: "  Test  " } }),
    "Test",
  );
  assert.equal(
    businessName({ user_metadata: { business: "a".repeat(200) } }).length,
    100,
  );
});
test("runtime Supabase config can change without a build or Codespaces variables", () => {
  const original = { ...process.env };
  try {
    process.env.SUPABASE_URL = "https://one.example.com";
    process.env.SUPABASE_PUBLISHABLE_KEY = "first";
    assert.equal(getServerSupabaseConfig().url, "https://one.example.com");
    process.env.SUPABASE_URL = "https://two.example.com";
    assert.equal(getServerSupabaseConfig().url, "https://two.example.com");
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    assert.throws(getServerSupabaseConfig, /Configure/);
  } finally {
    for (const k of [
      "SUPABASE_URL",
      "SUPABASE_PUBLISHABLE_KEY",
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    ]) {
      if (original[k] === undefined) delete process.env[k];
      else process.env[k] = original[k];
    }
  }
});
test("simulator bootstrap preserves verified IDs, stores no password, and is idempotent", () => {
  const owner = randomUUID(),
    member = randomUUID(),
    orgId = randomUUID();
  const viewer = {
    id: member,
    orgId,
    name: "Member",
    email: "real@example.com",
    role: "member" as const,
  };
  ensureDemoWorkspace(viewer, "Business", owner);
  const first = readWorkspace(orgId);
  ensureDemoWorkspace(viewer, "Business", owner);
  assert.equal(readWorkspace(orgId).agents[0].id, first.agents[0].id);
  const record = db()
    .prepare("SELECT password,email FROM users WHERE id=?")
    .get(member)!;
  assert.equal(record.password, "");
  assert.notEqual(record.email, viewer.email);
  const org = db()
    .prepare("SELECT owner_id FROM organizations WHERE id=?")
    .get(orgId)!;
  assert.equal(org.owner_id, owner);
});
