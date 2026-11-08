import { spawn } from "node:child_process";
import { existsSync, mkdirSync, accessSync, constants } from "node:fs";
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
]) {
  const child = run(args);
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
