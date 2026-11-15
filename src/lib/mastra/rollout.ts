import { readFileSync } from "node:fs";
import { z } from "zod";

const flags = z.object({ workspaces: z.array(z.uuid()).max(100) }).strict();
/** Deployment-admin-owned file, never request data. Re-read at each action boundary.
 * Missing, malformed or unavailable configuration always disables the new engine. */
export function mastraEnabled(workspaceId?: string): boolean {
  if (!workspaceId || process.env.MASTRA_AGENT_ENGINE_ENABLED !== "true")
    return false;
  const file = process.env.MASTRA_WORKSPACE_FLAGS_FILE;
  if (!file) return false;
  try {
    const raw = readFileSync(file, "utf8");
    if (raw.length > 16000) return false;
    return flags.parse(JSON.parse(raw)).workspaces.includes(workspaceId);
  } catch {
    return false;
  }
}
