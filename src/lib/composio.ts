import "server-only";
import { Composio } from "@composio/core";
import { AppError } from "./security";
import type { Viewer } from "./types";

let client: Composio | undefined;

export function getComposio() {
  const apiKey = process.env.COMPOSIO_API_KEY?.trim();
  if (!apiKey)
    throw new AppError(
      "Composio is not configured. Set COMPOSIO_API_KEY on the server.",
      503,
    );
  client ??= new Composio({
    apiKey,
    allowTracking: false,
    disableVersionCheck: true,
  });
  return client;
}

// Pass a viewer returned by requireViewer(), never IDs from a request body.
export function composioUserId(viewer: Pick<Viewer, "id" | "orgId">) {
  return `agentos:${viewer.orgId}:${viewer.id}`;
}
