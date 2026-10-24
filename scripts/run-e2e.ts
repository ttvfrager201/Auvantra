import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
try {
  // Local Supabase only: never create browser-test users in the configured cloud project.
  const cli = path.resolve("node_modules/.bin/supabase");
  const status =
    process.env.SUPABASE_TEST_URL && process.env.SUPABASE_TEST_KEY
      ? {
          API_URL: process.env.SUPABASE_TEST_URL,
          PUBLISHABLE_KEY: process.env.SUPABASE_TEST_KEY,
        }
      : JSON.parse(
          execFileSync(cli, ["status", "-o", "json"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
          }),
        );
  const url = status.API_URL;
  if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname))
    throw new Error("Tests require local Supabase.");
  const key = status.PUBLISHABLE_KEY || status.ANON_KEY;
  if (!key) throw new Error("No local Supabase publishable key found.");
  const result = spawnSync(
    path.resolve("node_modules/.bin/playwright"),
    ["test", ...process.argv.slice(2)],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        SUPABASE_URL: url,
        SUPABASE_PUBLISHABLE_KEY: key,
        ENABLE_GEMINI: "false",
      },
    },
  );
  process.exitCode = result.status ?? 1;
} catch {
  console.error(
    "Start local Supabase first: npm run supabase:start. Browser tests never use your cloud project.",
  );
  process.exitCode = 1;
}
