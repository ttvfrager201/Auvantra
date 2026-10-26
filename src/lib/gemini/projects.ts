import { AppError } from "../security";
import { safeId, type KeyConfig } from "./config";
const cache = new Map<string, { project: string; expires: number }>();
/** lookupKey needs Google Cloud OAuth, not merely a Gemini API key. Never infer a project from key bytes. */
export async function resolveKeyProjects(
  keys: KeyConfig[],
  accessToken?: string,
  fetcher: typeof fetch = fetch,
): Promise<KeyConfig[]> {
  const resolved = await Promise.all(
    keys.map(async (key) => {
      if (!accessToken) return { ...key };
      const cached = cache.get(key.id);
      let project =
        cached && cached.expires > Date.now() ? cached.project : undefined;
      if (!project) {
        try {
          const url = new URL(
            "https://apikeys.googleapis.com/v2/keys:lookupKey",
          );
          url.searchParams.set("keyString", key.secret);
          const result = await fetcher(url, {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(5000),
            cache: "no-store",
          });
          if (result.ok) {
            const data = await result.json();
            const match =
              typeof data.parent === "string"
                ? /^projects\/(\d+)\/locations\//.exec(data.parent)
                : null;
            project = match?.[1];
            if (project)
              cache.set(key.id, { project, expires: Date.now() + 300000 });
          }
        } catch {
          /* Unresolved credentials must never be counted as independent capacity. */
        }
      }
      if (key.project && project && key.project !== project)
        throw new AppError(
          "Configured Gemini project number does not match Google's key lookup.",
          503,
        );
      return { ...key, project: project || key.project, verified: !!project };
    }),
  );
  return resolved;
}
export type GeminiProject = {
  id: string;
  label: string;
  identity: "verified" | "configured" | "unknown-shared";
  keys: KeyConfig[];
};
export function groupKeyProjects(keys: KeyConfig[]): GeminiProject[] {
  // Any unresolved key might belong to any configured project: collapse the entire set.
  if (keys.some((key) => !key.project))
    return [
      {
        id: "unresolved-shared",
        label: "Shared pool · project unverified",
        identity: "unknown-shared",
        keys,
      },
    ];
  const groups = new Map<string, GeminiProject>();
  for (const key of keys) {
    const project = key.project!;
    const id = safeId(project);
    const group = groups.get(id) || {
      id,
      label: `Project •••${project.slice(-4)}`,
      identity: "verified" as GeminiProject["identity"],
      keys: [],
    };
    group.keys.push(key);
    if (!key.verified) group.identity = "configured";
    groups.set(id, group);
  }
  return [...groups.values()];
}
