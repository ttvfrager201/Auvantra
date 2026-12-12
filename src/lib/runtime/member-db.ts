import { Pool } from "pg";
import { pgDb } from "./db";
let pool: Pool | undefined;
export function memberDb(user: string) {
  const url = process.env.RUNTIME_DATABASE_URL;
  if (!url) throw new Error("Runtime database unavailable");
  pool ??= new Pool({
    connectionString: url,
    max: 6,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 5000,
  });
  return pgDb(pool, user);
}
