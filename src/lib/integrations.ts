import "server-only";
import { getComposio, composioUserId } from "./composio";
import { AppError } from "./security";
import type { Viewer } from "./types";

export type IntegrationApp = {
  slug: string;
  name: string;
  description: string;
  logo: string;
  categories: string[];
  tools: number;
  noAuth: boolean;
};
let catalog: { apps: IntegrationApp[]; expires: number } | undefined;
let loading: Promise<IntegrationApp[]> | undefined;

export async function integrationCatalog() {
  if (catalog && catalog.expires > Date.now()) return catalog.apps;
  if (loading) return loading;
  loading = (async () => {
    const apps = new Map<string, IntegrationApp>();
    let cursor: string | undefined;
    const cursors = new Set<string>();
    do {
      const result = await getComposio()
        .getClient()
        .toolkits.list(
          { limit: 1000, cursor, sort_by: "usage" },
          { signal: AbortSignal.timeout(20000) },
        );
      for (const app of result.items) {
        apps.set(app.slug, {
          slug: app.slug,
          name: app.name,
          description:
            app.meta.description || "Connect this app to your workspace.",
          logo: app.meta.logo || "",
          categories: (app.meta.categories || []).map((c) => c.name),
          tools: app.meta.tools_count || 0,
          noAuth: app.no_auth || false,
        });
      }
      cursor = result.next_cursor || undefined;
      if (cursor && cursors.has(cursor))
        throw new Error("Repeated catalog cursor");
      if (cursor) cursors.add(cursor);
    } while (cursor);
    const result = [...apps.values()];
    catalog = { apps: result, expires: Date.now() + 5 * 60 * 1000 };
    return result;
  })();
  try {
    return await loading;
  } finally {
    loading = undefined;
  }
}

export async function connectedIntegrations(
  viewer: Viewer,
  connectionId?: string,
) {
  let confirmedSlug: string | null = null;
  const connected = new Set<string>();
  const expired = new Set<string>();
  const accounts: {
    id: string;
    slug: string;
    status: string;
    authConfigId?: string;
    label?: string;
  }[] = [];
  let cursor: string | undefined;
  do {
    const page = await getComposio().connectedAccounts.list(
      {
        userIds: [composioUserId(viewer)],
        statuses: ["ACTIVE", "EXPIRED", "INITIATED", "FAILED"],
        accountType: "PRIVATE",
        limit: 100,
        cursor,
      },
      { signal: AbortSignal.timeout(20000) },
    );
    for (const account of page.items) {
      if (account.isDisabled) continue;
      if (account.status === "ACTIVE") {
        accounts.push({
          id: account.id,
          slug: account.toolkit.slug,
          status: account.status,
          authConfigId: account.authConfig?.id,
          ...(account.alias?.trim()
            ? { label: account.alias.trim().slice(0, 200) }
            : {}),
        });
        connected.add(account.toolkit.slug);
        if (account.id === connectionId) confirmedSlug = account.toolkit.slug;
      } else if (account.status === "EXPIRED") {
        expired.add(account.toolkit.slug);
      }
    }
    cursor = page.nextCursor || undefined;
  } while (cursor);
  return {
    connected: [...connected],
    expired: [...expired].filter((s) => !connected.has(s)),
    accounts,
    confirmedSlug,
  };
}

export function integrationError(error: unknown) {
  if (error instanceof AppError) return error;
  let cause: unknown = error;
  for (
    let depth = 0;
    cause && typeof cause === "object" && depth < 5;
    depth++
  ) {
    const item = cause as { status?: number; cause?: unknown };
    if (item.status === 401 || item.status === 403)
      return new AppError(
        "Composio access was rejected. Ask your administrator to check the project API key and permissions.",
        503,
      );
    if (item.status === 429)
      return new AppError(
        "Composio's rate limit was reached. Please retry shortly.",
        429,
      );
    cause = item.cause;
  }
  return new AppError(
    "Could not reach Composio. Please retry. Some apps may require an auth configuration in your Composio project.",
    503,
  );
}
