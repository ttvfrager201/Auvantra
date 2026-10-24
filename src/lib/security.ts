import { createHash } from "node:crypto";
import { db, transaction } from "./db";
export class AppError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export function rateLimit(key: string, limit = 20, windowMs = 60_000) {
  transaction(() => {
    const row = db()
      .prepare("SELECT count,reset_at FROM rate_limits WHERE key=?")
      .get(key) as { count: number; reset_at: number } | undefined;
    const current = row && row.reset_at > Date.now();
    if (current && row.count >= limit)
      throw new AppError("Too many requests. Please try again shortly.", 429);
    db()
      .prepare(
        "INSERT INTO rate_limits(key,count,reset_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET count=excluded.count,reset_at=excluded.reset_at",
      )
      .run(
        key,
        current ? row.count + 1 : 1,
        current ? row.reset_at : Date.now() + windowMs,
      );
  });
}
