import { mkdirSync, chownSync, existsSync, lstatSync } from "node:fs";
import path from "node:path";
// Railway mounts the volume after image creation. Prepare it, then drop privileges.
const directory = path.resolve(process.env.AGENTOS_DATA_DIR || "/data");
if (directory !== "/data" && !directory.startsWith("/data/"))
  throw new Error(
    "The production container expects its persistent volume under /data.",
  );
mkdirSync(directory, { recursive: true, mode: 0o700 });
if (process.getuid?.() === 0) {
  chownSync(directory, 1000, 1000);
  for (const file of [
    "agentos.sqlite",
    "agentos.sqlite-wal",
    "agentos.sqlite-shm",
  ]) {
    const target = path.join(directory, file);
    if (existsSync(target) && !lstatSync(target).isSymbolicLink())
      chownSync(target, 1000, 1000);
  }
  process.setgid(1000);
  process.setuid(1000);
}
await import("./start-production.mjs");
