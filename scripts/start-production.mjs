import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  accessSync,
  constants,
  writeFileSync,
} from "node:fs";
import path from "node:path";

// Keep both processes in one Railway service so their SQLite transactions share a volume.
if (process.env.AUVANTRA_RUNTIME_ROLE === "frontend" || process.env.VERCEL)
  throw new Error(
    "The production supervisor belongs on Railway, not on the Vercel frontend.",
  );
const node = process.execPath;
const run = (args, options = {}) =>
  spawn(node, args, { stdio: "inherit", env: process.env, ...options });
const validation = run([
  "--conditions=react-server",
  "--import",
  "tsx",
  "scripts/validate-deployment.ts",
]);
const validationCode = await new Promise((resolve) =>
  validation.once("exit", resolve),
);
if (validationCode !== 0) process.exit(1);
const directory = process.env.AGENTOS_DATA_DIR;
mkdirSync(directory, { recursive: true, mode: 0o700 });
accessSync(directory, constants.R_OK | constants.W_OK);
const server =
  process.env.AUVANTRA_SERVER_ENTRY ||
  (existsSync("server.js") ? "server.js" : ".next/standalone/server.js");
if (!existsSync(server))
  throw new Error("Build the standalone server before starting production.");
const children = new Map();
let stopping = false;
let exitCode = 0;
let deadline;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  for (const child of children.values())
    if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
  deadline = setTimeout(() => {
    for (const child of children.values())
      if (child.exitCode === null) child.kill("SIGKILL");
    process.exit(exitCode || 1);
  }, 150000);
  deadline.unref();
  if (!children.size) process.exit(exitCode);
}
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => shutdown(0));
const runtimeWorkers = process.env.AUVANTRA_RUNTIME_WORKERS === "1";
let topology;
if (
  runtimeWorkers ||
  process.env.AUVANTRA_RUNTIME_ROLE === "backend" ||
  process.env.RAILWAY_ENVIRONMENT_ID
) {
  if (
    !process.env.RUNTIME_DATABASE_URL ||
    (runtimeWorkers &&
      (!process.env.COMPOSIO_WEBHOOK_SECRET || !process.env.OPENROUTER_API_KEY))
  )
    throw new Error("Missing runtime worker configuration");
  const { Client } = await import("pg");
  topology = new Client({
    connectionString: process.env.RUNTIME_DATABASE_URL,
    application_name: "auvantra-volume-owner",
  });
  await topology.connect();
  const {
    rows: [role],
  } = await topology.query(
    "select not rolsuper and not rolbypassrls and not rolinherit and not rolcreaterole and not rolcreatedb and not pg_has_role(current_user,'rt_rollout_operator','MEMBER') and pg_has_role(current_user,'rt_worker','MEMBER') and not pg_has_role(current_user,'service_role','MEMBER') ok from pg_roles where rolname=current_user",
  );
  if (!role.ok) throw new Error("Use a dedicated NOINHERIT runtime login");
  const {
    rows: [lock],
  } = await topology.query("select pg_try_advisory_lock(617,7001) held");
  if (!lock.held) throw new Error("Another service owns the automation volume");
  topology.on("error", () => shutdown(1));
}
for (const [name, args] of [
  ["web", [path.resolve(server)]],
  [
    "worker",
    [
      "--conditions=react-server",
      "--import",
      "tsx",
      "scripts/workflow-worker.ts",
    ],
  ],
  ...(runtimeWorkers
    ? ["chat", "automation"].map((kind) => [
        "runtime-" + kind,
        [
          "--conditions=react-server",
          "--import",
          "tsx",
          "scripts/runtime-" + kind + "-worker.ts",
        ],
      ])
    : []),
]) {
  const isRuntime = name.startsWith("runtime-");
  const child = run(
    args,
    isRuntime ? { stdio: ["inherit", "inherit", "inherit", "ipc"] } : {},
  );
  if (isRuntime)
    child.on("message", (message) => {
      if (message === "poll-ok")
        writeFileSync(
          path.join(directory, name + ".heartbeat"),
          String(Date.now()),
          { mode: 0o600 },
        );
    });
  children.set(name, child);
  child.once("error", () => {
    console.error(`${name} could not start.`);
    shutdown(1);
  });
  child.once("exit", (code, signal) => {
    children.delete(name);
    if (!stopping) {
      console.error(
        `${name} exited (${code ?? signal}); restarting the service is required.`,
      );
      shutdown(1);
    }
    if (stopping && !children.size) {
      clearTimeout(deadline);
      process.exit(exitCode);
    }
  });
}
