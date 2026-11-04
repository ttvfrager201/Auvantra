import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
const employee = "30000000-0000-4000-8000-000000000001";
const bundled = build({
  entryPoints: ["src/app/api/jobs/route.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  plugins: [
    {
      name: "job-api-fixtures",
      setup(b) {
        b.onResolve(
          {
            filter:
              /^@\/lib\/(auth|supabase\/server|supabase\/agents|workflows\/services|jobs\/store|jobs\/connections|jobs\/event-plan|jobs\/trigger-cleanup|composio)$/,
          },
          (args) => ({ path: args.path, namespace: "fixture" }),
        );
        b.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
          loader: "js",
          resolveDir: process.cwd(),
          contents:
            args.path === "@/lib/jobs/trigger-cleanup"
              ? "export const releaseCancelledSource=async()=>{};export const releaseCancelledJobSources=async()=>{};"
              : args.path === "@/lib/auth"
                ? `import{AppError}from${JSON.stringify(path.resolve("src/lib/security.ts"))};export{AppError};export const rateLimit=()=>{};export async function requireViewer(owner){const role=globalThis.__jobRole;if(!role)throw new AppError('Sign in',401);if(owner&&role!=='owner')throw new AppError('Owner required',403);return{id:'owner',orgId:'org',role};}`
                : args.path === "@/lib/supabase/server"
                  ? "export const createClient=async()=>({});"
                  : args.path === "@/lib/supabase/agents"
                    ? `export const listAgents=async()=>[{id:'${employee}',status:'active'}];`
                    : args.path === "@/lib/jobs/event-plan"
                      ? 'export const planJobEvent=async()=>{throw new Error("No event metadata fixture");};'
                      : args.path === "@/lib/jobs/connections"
                        ? 'export const jobConnections=async()=>[{accountId:"account",toolkit:"gmail",name:"Gmail",mode:"ask"}];'
                        : args.path === "@/lib/jobs/store"
                          ? 'export const stateError=e=>new Error(e.message);export class JobStore{async snapshot(user){globalThis.__jobRead=user;return{jobs:[],steps:[],events:[]};}async create(user,input,definition,extra){globalThis.__jobStarts=(globalThis.__jobStarts||0)+1;return{id:"job",...input,definition,...extra};}async get(){return{id:"job"};}}'
                          : args.path === "@/lib/workflows/services"
                            ? 'export const workerDatabase=()=>({});export const workflowServices=()=>({});export const rejectSecrets=()=>{};export const discoverAuthorizedTools=async()=>({tools:[{slug:"GMAIL_REPLY_TO_THREAD"}]});export const generate=async()=>({});export const workflowStore=()=>({health:()=>({available:true})});'
                            : 'export const getComposio=()=>({});export const composioUserId=()=>"user";',
        }));
      },
    },
  ],
}).then((result) => {
  const module = { exports: {} };
  new Function("require", "module", "exports", result.outputFiles[0].text)(
    createRequire(path.resolve("tests/jobs-api.test.ts")),
    module,
    module.exports,
  );
  return module.exports as {
    GET: () => Promise<Response>;
    POST: (r: Request) => Promise<Response>;
  };
});
function post(body: unknown, origin = "http://localhost") {
  return new Request("http://localhost/api/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
test("Job Start requires verified owner identity, trusted origin, valid scope and bounded input", async () => {
  const api = await bundled;
  const state = globalThis as typeof globalThis & {
    __jobRole?: string;
    __jobStarts?: number;
    __jobRead?: { id: string; orgId: string };
  };
  state.__jobRole = undefined;
  assert.equal((await api.GET()).status, 401);
  state.__jobRole = "member";
  assert.equal((await api.POST(post({ action: "start" }))).status, 403);
  state.__jobRole = "owner";
  const input = {
    objective: "Check Gmail exam grades and prepare the appropriate reply.",
    employeeId: employee,
    key: "40000000-0000-4000-8000-000000000001",
  };
  assert.equal(
    (await api.POST(post({ action: "start", input }, "http://evil.example")))
      .status,
    403,
  );
  assert.equal(
    (
      await api.POST(
        post({ action: "start", input: { ...input, mode: "autopilot" } }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await api.POST(
        post({
          action: "start",
          input: {
            ...input,
            employeeId: "30000000-0000-4000-8000-000000000002",
          },
        }),
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await api.POST(
        post({
          action: "start",
          input: {
            ...input,
            mode: "autopilot",
            confirmation: true,
            scopes: [
              {
                employeeId: employee,
                toolkit: "gmail",
                accountId: "foreign",
                tools: ["GMAIL_REPLY_TO_THREAD"],
                recipients: ["person@example.test"],
              },
            ],
          },
        }),
      )
    ).status,
    403,
  );
  assert.equal((await api.POST(post("x".repeat(50001)))).status, 413);
  assert.equal((await api.POST(post("{invalid"))).status, 400);
  const webhookSecret = process.env.COMPOSIO_WEBHOOK_SECRET;
  delete process.env.COMPOSIO_WEBHOOK_SECRET;
  assert.equal(
    (
      await api.POST(
        post({ action: "start", input: { ...input, timing: "event" } }),
      )
    ).status,
    503,
  );
  if (webhookSecret) process.env.COMPOSIO_WEBHOOK_SECRET = webhookSecret;
  assert.equal(state.__jobStarts || 0, 0);
  const response = await api.POST(post({ action: "start", input }));
  assert.equal(response.status, 200);
  assert.equal(state.__jobStarts, 1);
  assert.equal((await api.GET()).status, 200);
  assert.deepEqual(state.__jobRead, {
    id: "owner",
    orgId: "org",
    role: "owner",
  });
  state.__jobRole = undefined;
});
