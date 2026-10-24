import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { createClient } from "@supabase/supabase-js";
async function main() {
  if (existsSync(".env.local")) loadEnvFile(".env.local");
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    console.error(
      "Missing Supabase URL or publishable key. Add both to .env.local; see docs/SUPABASE.md.",
    );
    process.exit(1);
  }
  try {
    const client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) =>
          fetch(input, { ...init, signal: AbortSignal.timeout(15000) }),
      },
    });
    const { error } = await client.from("organizations").select("id").limit(1);
    if (error?.code === "PGRST205") {
      console.error(
        "Supabase is reachable, but the AgentOS tables have not been created. Apply supabase/migrations/202610240001_foundation.sql in the SQL Editor, then rerun this check.",
      );
      process.exitCode = 1;
      return;
    }
    if (error && error.code !== "42501") throw new Error(error.message);
    console.log(
      "Supabase connection works and the organizations table is available.",
    );
    console.log(
      "This anonymous connectivity check does not verify signed-in tenant isolation.",
    );
  } catch (error) {
    console.error(
      "Supabase check failed:",
      error instanceof Error ? error.message : "Unknown error",
    );
    process.exitCode = 1;
  }
}
void main();
