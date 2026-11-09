import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  copyFileSync,
  rmSync,
} from "node:fs";
import { loadEnvFile } from "node:process";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
if (existsSync(".env.local")) loadEnvFile(".env.local");
const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const origin = process.env.APP_URL;
if (!url || !origin)
  throw new Error("Configure SUPABASE_URL and APP_URL first.");
const ref =
  process.env.SUPABASE_PROJECT_REF || new URL(url).hostname.split(".")[0];
if (!/^[a-z]{20}$/.test(ref))
  throw new Error("Set SUPABASE_PROJECT_REF for this project.");
const site = new URL(origin).origin;
const origins = [
  ...new Set([
    site,
    ...(process.env.AUTH_ADDITIONAL_ORIGINS || "")
      .split(",")
      .filter(Boolean)
      .map((value) => new URL(value.trim()).origin),
  ]),
];
const workdir = mkdtempSync(path.join(tmpdir(), "agentos-config-"));
try {
  mkdirSync(path.join(workdir, "supabase", "templates"), { recursive: true });
  for (const template of ["confirmation", "magic-link"]) {
    copyFileSync(
      `supabase/templates/${template}.html`,
      path.join(workdir, `supabase/templates/${template}.html`),
    );
  }
  // Declare only the Auth fields managed by AgentOS; leave all other remote settings alone.
  writeFileSync(
    path.join(workdir, "supabase/config.toml"),
    `project_id = "agentos"\n[auth]\nsite_url = ${JSON.stringify(site)}\nadditional_redirect_urls = ${JSON.stringify(origins.flatMap((value) => [value + "/auth/callback", value + "/auth/confirm"]))}\n[auth.email]\nenable_confirmations = true\n${process.argv.includes("--email-template") ? '[auth.email.template.confirmation]\nsubject = "Confirm your email · Auvantra"\ncontent_path = "./supabase/templates/confirmation.html"\n[auth.email.template.magic_link]\nsubject = "Your sign-in link · Auvantra"\ncontent_path = "./supabase/templates/magic-link.html"\n' : ""}`,
  );
  const push = process.argv.includes("--push");
  execFileSync(
    path.resolve("node_modules/.bin/supabase"),
    [
      "config",
      push ? "push" : "diff",
      "--workdir",
      workdir,
      "--project-ref",
      ref,
      ...(push ? ["--yes"] : []),
    ],
    { stdio: "inherit" },
  );
} finally {
  rmSync(workdir, { recursive: true, force: true });
}
