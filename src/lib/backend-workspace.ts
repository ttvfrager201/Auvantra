import "server-only";
import { cookies } from "next/headers";
import { backendOrigin } from "./deployment";
import { AppError } from "./security";
import type { Viewer, Workspace } from "./types";

/** Forward only the verified user's Supabase cookies to the configured backend. */
export async function backendJson<T>(path: string): Promise<T> {
  const origin = backendOrigin();
  if (!origin) throw new AppError("The backend is not configured.", 503);
  const target = new URL(path, origin);
  if (!path.startsWith("/api/") || target.origin !== origin)
    throw new AppError("Invalid backend request.", 500);
  const store = await cookies();
  const cookie = store
    .getAll()
    .filter(({ name }) => name.startsWith("sb-"))
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
  if (!cookie) throw new AppError("Please sign in to continue.", 401);
  let response: Response;
  try {
    response = await fetch(target, {
      headers: { cookie, accept: "application/json" },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new AppError(
      "The workspace backend is unavailable. Your work is saved.",
      503,
    );
  }
  if (!response.ok)
    throw new AppError(
      "The workspace backend is unavailable. Your work is saved.",
      [401, 403].includes(response.status) ? response.status : 503,
    );
  return response.json() as Promise<T>;
}
/** SSR uses the same authenticated API as the browser. No durable files live on Vercel. */
export async function backendWorkspace(viewer: Viewer): Promise<Workspace> {
  const data = await backendJson<Workspace & { viewer: Viewer }>(
    "/api/workspace",
  );
  if (
    data.viewer?.id !== viewer.id ||
    data.viewer?.orgId !== viewer.orgId ||
    !Array.isArray(data.agents) ||
    !data.business
  )
    throw new AppError("The backend returned an invalid workspace.", 503);
  return data;
}
