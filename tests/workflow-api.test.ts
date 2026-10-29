import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
const result = build({
  entryPoints: ["src/app/api/workflows/route.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  plugins: [
    {
      name: "workflow-api-fixtures",
      setup(b) {
        b.onResolve(
          {
            filter:
              /^@\/lib\/(auth|supabase\/server|supabase\/agents|workflows\/services|composio|workspace)$/,
          },
          (args) => ({ path: args.path, namespace: "fixture" }),
        );
        b.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
          loader: "js",
          resolveDir: process.cwd(),
          contents:
            args.path === "@/lib/auth"
              ? `import {AppError} from ${JSON.stringify(path.resolve("src/lib/security.ts"))};export {AppError};export const rateLimit=()=>{};export async function requireViewer(owner){const role=globalThis.__wfRole;if(!role)throw new AppError('Sign in',401);if(owner&&role!=='owner')throw new AppError('Owner required',403);return {id:'owner',orgId:'org',role};}`
              : args.path === "@/lib/supabase/server"
                ? "export const createClient=async()=>({});"
                : args.path === "@/lib/supabase/agents"
                  ? "export const listAgents=async()=>[];"
                  : args.path === "@/lib/workflows/services"
                    ? "export const workflowStore=()=>({snapshot:()=>({workflows:[],runs:[],steps:[],approvals:[],notifications:[]})}); export const proposeWorkflow=async()=>({});export const rejectSecrets=()=>{};"
                    : args.path === "@/lib/workspace"
                      ? "export const loadWorkspace=async()=>({agents:[]});"
                      : 'export const getComposio=()=>({});export const composioUserId=()=>"scoped-user";',
        }));
      },
    },
  ],
}).then((r) => {
  const m = { exports: {} };
  new Function("require", "module", "exports", r.outputFiles[0].text)(
    createRequire(path.resolve("tests/workflow-api.test.ts")),
    m,
    m.exports,
  );
  return m.exports as {
    GET: () => Promise<Response>;
    POST: (r: Request) => Promise<Response>;
  };
});
function post(body: string, origin = true) {
  return new Request("http://localhost/api/workflows", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(origin ? { Origin: "http://localhost" } : {}),
    },
    body,
  });
}
test("workflow API independently verifies authentication, owner role, origin, size and schema", async () => {
  const api = await result;
  const state = globalThis as typeof globalThis & { __wfRole?: string };
  try {
    state.__wfRole = undefined;
    assert.equal((await api.GET()).status, 401);
    state.__wfRole = "member";
    assert.equal(
      (
        await api.POST(
          post(
            '{"action":"pause","id":"a1111111-1111-4111-8111-111111111111"}',
          ),
        )
      ).status,
      403,
    );
    state.__wfRole = "owner";
    assert.equal((await api.POST(post("{}", false))).status, 403);
    assert.equal((await api.POST(post("not-json"))).status, 400);
    assert.equal(
      (
        await api.POST(
          post('{"action":"run","id":"other-org-id","key":"request-key"}'),
        )
      ).status,
      400,
    );
    assert.equal((await api.POST(post("x".repeat(100001)))).status, 413);
    const get = await api.GET();
    assert.equal(get.status, 200);
    assert.equal(get.headers.get("Cache-Control"), "no-store");
  } finally {
    delete state.__wfRole;
  }
});
