// Codespaces terminates HTTPS before forwarding to Next.js on localhost.
// Fetch Metadata lets browsers attest same-origin requests across that proxy.
export function trustedRequestOrigin(req: Request, appUrl?: string) {
  const origin = req.headers.get("origin");
  if (!origin) return null;
  try {
    const parsed = new URL(origin);
    if (
      !["https:", "http:"].includes(parsed.protocol) ||
      parsed.origin !== origin
    )
      return null;
    const allowed = new Set([new URL(req.url).origin]);
    if (appUrl) allowed.add(new URL(appUrl).origin);
    if (
      req.headers.get("sec-fetch-site") === "same-origin" ||
      allowed.has(origin)
    )
      return origin;
  } catch {
    return null;
  }
  return null;
}

export function integrationCallbackUrl(requestOrigin: string, appUrl?: string) {
  const configured = appUrl ? new URL(appUrl) : undefined;
  const isLoopback = (url: URL) =>
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const publicOrigin =
    configured && !isLoopback(configured)
      ? configured.origin
      : new URL(requestOrigin).origin;
  return `${publicOrigin}/dashboard/integrations`;
}
