import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

// Exercise the real auth helper without contacting Supabase or writing cookies.
test("magic links restrict access to existing users and handle delivery failures", async () => {
  const calls: unknown[] = [];
  let error: { code: string; status: number } | null = null;
  const key = "__magicLinkAuthTest";
  const globals = globalThis as unknown as Record<string, unknown>;
  globals[key] = {
    createClient: async () => ({
      auth: {
        signInWithOtp: async (options: unknown) => {
          calls.push(options);
          return { error };
        },
      },
    }),
  };
  try {
    const result = await build({
      entryPoints: ["src/lib/auth.ts"],
      bundle: true,
      write: false,
      platform: "node",
      format: "cjs",
      plugins: [
        {
          name: "auth-fixtures",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) =>
              args.kind === "entry-point"
                ? undefined
                : { path: args.path, namespace: "fixture" },
            );
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
              contents:
                args.path === "./supabase/server"
                  ? `export const createClient = globalThis.${key}.createClient;`
                  : args.path === "./security"
                    ? `export class AppError extends Error { constructor(message, status = 400) { super(message); this.status = status; } } export const digest = () => {}; export const rateLimit = () => {};`
                    : `export const cache = fn => fn; export const cookies = () => {}; export const runtimeRole = () => {}; export const findMembership = () => {}; export const provisionWorkspace = () => {}; export const ensureDemoWorkspace = () => {}; export const billingStage = () => {}; export const billingQueryError = () => {};`,
            }));
          },
        },
      ],
    });
    const module = {
      exports: {} as {
        sendMagicLink?: (email: string, origin: string) => Promise<void>;
      },
    };
    new Function("module", "exports", result.outputFiles[0].text)(
      module,
      module.exports,
    );
    const send = module.exports.sendMagicLink!;
    await send("member@example.com", "https://app.example.com");
    assert.deepEqual(calls[0], {
      email: "member@example.com",
      options: {
        shouldCreateUser: false,
        emailRedirectTo: "https://app.example.com/auth/callback",
      },
    });
    for (const code of ["otp_disabled", "user_not_found"]) {
      error = { code, status: 400 };
      await send("unknown@example.com", "https://app.example.com");
    }
    error = { code: "over_email_send_rate_limit", status: 429 };
    await assert.rejects(
      send("member@example.com", "https://app.example.com"),
      { status: 429 },
    );
    error = { code: "unexpected_failure", status: 500 };
    await assert.rejects(
      send("member@example.com", "https://app.example.com"),
      { status: 503 },
    );
  } finally {
    delete globals[key];
  }
});
