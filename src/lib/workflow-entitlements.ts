import type { SupabaseClient } from "@supabase/supabase-js";
import type { Viewer } from "./types";
import type { Definition } from "./workflows/schema";
import { AppError } from "./security";

/** One transaction reserves the workflow and its schedule across both runners. */
export async function setWorkflowResources(
  database: SupabaseClient,
  user: Viewer,
  id: string,
  definition: Definition,
  active: boolean,
) {
  const { error } = await database.rpc("ai_set_workflow_resources", {
    p_org: user.orgId,
    p_key: id,
    p_kind: definition.trigger,
    p_active: active,
    p_schedule: definition.schedule || null,
  });
  if (error)
    throw new AppError(
      error.code === "P0001"
        ? error.message
        : "Workflow capacity could not be verified. Please try again.",
      error.code === "P0001" ? 409 : 503,
    );
}
