import { chatToolCache } from "./chat-tool-cache";

export type CapabilityQuery = {
  authConfigIds: string[];
  search?: string;
  limit: number;
};
export type CatalogTool = {
  slug: string;
  name: string;
  toolkit?: { slug: string };
};
/** The SDK's catalog API has no cursor. Treat hitting this cap as bounded discovery,
 * never as proof that the provider has no other supported operations. */
export const catalogLimit = 1000;
export async function authorizedCatalog<T extends CatalogTool>(
  access: {
    scope: string;
    toolkit: string;
    authConfigIds: string[];
    limit?: number;
  },
  load: (query: CapabilityQuery) => Promise<T[]>,
  search?: string,
): Promise<T[]> {
  if (!access.authConfigIds.length)
    throw new Error(
      "The connected account's authorized tool configuration is unavailable. Reconnect this app.",
    );
  const ids = [...new Set(access.authConfigIds)].sort();
  return chatToolCache.get(
    access.scope,
    JSON.stringify(["catalog-v3", access.toolkit, ids, search, access.limit]),
    async () => {
      const result = await load({
        authConfigIds: ids,
        limit: Math.min(
          access.limit || (search ? 100 : catalogLimit),
          catalogLimit,
        ),
        ...(search ? { search } : {}),
      });
      return result.filter((t) => t.toolkit?.slug === access.toolkit);
    },
  );
}
