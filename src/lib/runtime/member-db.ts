import { Pool } from "pg";
import { pgDb } from "./db";
let pool: Pool | undefined;
let controlPool: Pool | undefined;
export function memberDb(user: string, channel: "work" | "control" = "work") {
  const url = process.env.RUNTIME_DATABASE_URL;
  if (!url) throw new Error("Runtime database unavailable");
  const existing = channel === "control" ? controlPool : pool;
  const selected =
    existing ??
    new Pool({
      connectionString: url,
      max: channel === "control" ? 2 : 6,
      application_name: "runtime-" + channel,
      query_timeout: channel === "control" ? 4000 : 6000,
      statement_timeout: channel === "control" ? 3000 : 5000,
      lock_timeout: channel === "control" ? 1000 : 2000,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 5000,
    });
  if (channel === "control") controlPool = selected;
  else pool = selected;
  return pgDb(selected, user, channel);
}
