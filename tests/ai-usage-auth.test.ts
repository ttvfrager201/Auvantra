import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import path from "node:path";
const output = build({
  entryPoints: ["src/app/api/ai-usage/route.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  packages: "external",
  plugins: [
    {
      name: "isolated-auth-fixture",
      setup(build) {
        build.onResolve(
          { filter: /^@\/lib\/(auth|gemini\/runtime)$/ },
          (args) => ({ path: args.path, namespace: "fixture" }),
        );
        build.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
          loader: "js",
          resolveDir: process.cwd(),
          contents: args.path.endsWith("auth")
            ? `import {AppError} from ${JSON.stringify(path.resolve("src/lib/security.ts"))};export async function requireViewer(owner){if(owner!==true)throw new Error('Owner guard missing');if(!globalThis.__usageRole)throw new AppError('Sign in',401);if(globalThis.__usageRole!=='owner')throw new AppError('Owner required',403);return {id:'admin-user'};}`
            : `export async function geminiRuntime(){return {routes:[],scheduler:{snapshot:async()=>({models:[],events:[],queued:0})},projects:[{id:'masked',label:'Shared pool',identity:'unknown-shared',keys:[{id:'safe-fingerprint',label:'Key 1',secret:'NEVER_SEND_THIS_API_KEY'}]}]};}`,
        }));
      },
    },
  ],
}).then((result) => result.outputFiles[0].text);
test("AI Usage independently enforces owner/admin access and never exposes complete keys", async () => {
  const api = await import(
    `data:text/javascript;base64,${Buffer.from(await output).toString("base64")}`
  );
  const state = globalThis as typeof globalThis & { __usageRole?: string };
  const previous = process.env.GEMINI_ADMIN_USER_IDS;
  try {
    delete process.env.GEMINI_ADMIN_USER_IDS;
    state.__usageRole = undefined;
    assert.equal((await api.GET()).status, 401);
    state.__usageRole = "member";
    assert.equal((await api.GET()).status, 403);
    state.__usageRole = "owner";
    const response = await api.GET();
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.ok(!body.includes("NEVER_SEND_THIS_API_KEY"));
    assert.ok(body.includes("fingerprint"));
    process.env.GEMINI_ADMIN_USER_IDS = "some-other-admin";
    assert.equal((await api.GET()).status, 403);
  } finally {
    delete state.__usageRole;
    if (previous === undefined) delete process.env.GEMINI_ADMIN_USER_IDS;
    else process.env.GEMINI_ADMIN_USER_IDS = previous;
  }
});
