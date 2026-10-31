import "server-only";
import { getComposio, composioUserId } from "../composio";
import { db } from "../db";
import { permissionMode } from "../integration-permissions";
import { AppError } from "../security";
import type { Viewer } from "../types";
export async function jobConnections(user: Viewer, employeeId?: string) {
  const result = await getComposio().connectedAccounts.list(
    {
      userIds: [composioUserId(user)],
      statuses: ["ACTIVE"],
      accountType: "PRIVATE",
      limit: 100,
    },
    { signal: AbortSignal.timeout(15000) },
  );
  if (result.nextCursor)
    throw new AppError(
      "Too many connections to verify safely. Select accounts in Advanced.",
      409,
    );
  return result.items
    .filter((a) => !a.isDisabled && a.status === "ACTIVE")
    .map((a) => ({
      accountId: a.id,
      toolkit: a.toolkit.slug,
      name: a.toolkit.slug.replaceAll("_", " "),
      mode: employeeId ? permissionMode(db(), user, a.id, employeeId) : "ask",
    }));
}
