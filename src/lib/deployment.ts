export type RuntimeRole = "standalone" | "frontend" | "backend";
type Environment = Record<string, string | undefined>;

export function runtimeRole(env: Environment = process.env): RuntimeRole {
  const role =
    env.AUVANTRA_RUNTIME_ROLE || (env.VERCEL ? "frontend" : "standalone");
  if (!["standalone", "frontend", "backend"].includes(role))
    throw new Error(
      "AUVANTRA_RUNTIME_ROLE must be frontend, backend, or standalone.",
    );
  if (env.VERCEL && role !== "frontend")
    throw new Error(
      "Vercel must use the frontend role; the persistent API and worker run on Railway.",
    );
  return role as RuntimeRole;
}
export function backendOrigin(env: Environment = process.env): string | null {
  if (runtimeRole(env) !== "frontend") return null;
  if (!env.AUVANTRA_BACKEND_ORIGIN)
    throw new Error(
      "Set AUVANTRA_BACKEND_ORIGIN to the Railway HTTPS origin before deploying the Vercel frontend.",
    );
  const url = new URL(env.AUVANTRA_BACKEND_ORIGIN);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const localHttp =
    loopback &&
    url.protocol === "http:" &&
    (env.NODE_ENV !== "production" || env.AUVANTRA_DEPLOYMENT_TEST === "true");
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    (url.protocol !== "https:" && !localHttp)
  )
    throw new Error(
      "AUVANTRA_BACKEND_ORIGIN must be a plain HTTPS origin without credentials, path, or query.",
    );
  if (env.APP_URL && new URL(env.APP_URL).origin === url.origin)
    throw new Error(
      "The Railway backend origin must differ from the public frontend origin.",
    );
  return url.origin;
}
