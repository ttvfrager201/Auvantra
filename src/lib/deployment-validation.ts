import { backendOrigin, runtimeRole } from "./deployment";
type Environment = Record<string, string | undefined>;
export function deploymentProblems(env: Environment): string[] {
  const problems: string[] = [];
  let role: ReturnType<typeof runtimeRole>;
  try {
    role = runtimeRole(env);
  } catch (error) {
    return [(error as Error).message];
  }
  const need = (name: string, aliases: string[] = []) => {
    if (![name, ...aliases].some((key) => env[key]?.trim()))
      problems.push(`Missing ${name}.`);
  };
  need("APP_URL");
  try {
    const url = new URL(env.APP_URL || "");
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    )
      problems.push("APP_URL must be the public HTTPS website origin.");
  } catch {
    problems.push("APP_URL must be the public HTTPS website origin.");
  }
  need("SUPABASE_URL", ["NEXT_PUBLIC_SUPABASE_URL"]);
  need("SUPABASE_PUBLISHABLE_KEY", ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"]);
  if (role === "frontend") {
    try {
      backendOrigin(env);
    } catch (error) {
      problems.push((error as Error).message);
    }
    // Provider and service-role credentials belong exclusively to the backend.
    const privateKeys = Object.keys(env).filter((key) =>
      /^(OPENROUTER_API_KEY|SUPABASE_SERVICE_ROLE_KEY|STRIPE_(SECRET_KEY|WEBHOOK_SECRET)|COMPOSIO_(API_KEY|WEBHOOK_SECRET)|GEMINI_(API_KEY(?:_\d+)?|FALLBACK_API_KEYS|REDIS_REST_TOKEN|PROJECT_LOOKUP_ACCESS_TOKEN)|CAMPAIGN_UNSUBSCRIBE_(SECRET|PREVIOUS_SECRETS))$/.test(
        key,
      ),
    );
    for (const key of privateKeys)
      if (env[key])
        problems.push(
          `Remove ${key} from the frontend; keep it on Railway only.`,
        );
    return problems;
  }
  need("SUPABASE_SERVICE_ROLE_KEY");
  need("COMPOSIO_API_KEY");
  need("COMPOSIO_WEBHOOK_SECRET");
  need("AGENTOS_DATA_DIR");
  if (
    env.AGENTOS_DATA_DIR &&
    (!env.AGENTOS_DATA_DIR.startsWith("/") ||
      /^\/tmp(?:\/|$)/.test(env.AGENTOS_DATA_DIR))
  )
    problems.push(
      "AGENTOS_DATA_DIR must be an absolute persistent-volume path, normally /data.",
    );
  if (env.AUVANTRA_BACKEND_ORIGIN)
    problems.push(
      "Remove AUVANTRA_BACKEND_ORIGIN from the backend to prevent forwarding loops.",
    );
  const provider =
    env.MODEL_PROVIDER || (env.OPENROUTER_API_KEY ? "openrouter" : "gemini");
  if (provider === "openrouter") need("OPENROUTER_API_KEY");
  else if (provider === "gemini") {
    if (env.ENABLE_GEMINI !== "true")
      problems.push(
        "ENABLE_GEMINI must be true for the production AI service.",
      );
    if (
      !["GEMINI_API_KEY", "GEMINI_API_KEY_1", "GEMINI_API_KEY_2"].some(
        (key) => env[key],
      )
    )
      problems.push("Missing Gemini API key.");
    if (env.GEMINI_LIMITER_BACKEND === "redis") {
      need("GEMINI_REDIS_REST_URL");
      need("GEMINI_REDIS_REST_TOKEN");
    }
  } else problems.push("Unknown MODEL_PROVIDER.");
  if (env.BILLING_ENFORCEMENT !== "true")
    problems.push("BILLING_ENFORCEMENT must be true for production.");
  for (const key of [
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "STRIPE_PRICE_STARTER",
    "STRIPE_PRICE_PRO",
    "STRIPE_PRICE_BUSINESS",
  ])
    need(key);
  if (
    /^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY || "") &&
    env.STRIPE_LIVE_AUTHORIZED !== "true"
  )
    problems.push(
      "Live Stripe keys require explicit STRIPE_LIVE_AUTHORIZED=true.",
    );
  if (
    env.AUVANTRA_REQUIRE_LIVE_BILLING === "true" &&
    !/^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY || "")
  )
    problems.push(
      "Paid launch requires live Stripe keys; test payments are simulated.",
    );
  return problems;
}
