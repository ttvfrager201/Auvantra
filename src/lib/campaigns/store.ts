import type { SupabaseClient } from "@supabase/supabase-js";
import type { Viewer } from "../types";
import { AppError } from "../security";
import type { Campaign, Recipient } from "./model";
export class CampaignStore {
  constructor(public client: SupabaseClient) {}
  async command(
    op: string,
    id: string,
    user: Pick<Viewer, "orgId" | "id">,
    payload: Record<string, unknown> = {},
    token?: string | null,
  ) {
    const { data, error } = await this.client.rpc("campaign_command", {
      p_op: op,
      p_id: id,
      p_org: user.orgId,
      p_actor: user.id,
      p_payload: payload,
      p_token: token || null,
    });
    if (error) {
      if (["PGRST202", "42P01", "42883"].includes(error.code))
        throw new AppError(
          "Campaign delivery is not enabled on this deployment. Ask the workspace owner to apply the delivery update.",
          503,
        );
      throw new AppError(
        /access denied|not found/i.test(error.message)
          ? "Campaign access denied."
          : error.code === "23505"
            ? "This exact campaign already exists. Open its saved delivery review."
            : error.code === "P0001"
              ? error.message.slice(0, 500)
              : "Delivery state could not be updated. Your campaign is saved; refresh and try again.",
        409,
      );
    }
    return data;
  }
  async get(
    user: Pick<Viewer, "orgId" | "id">,
    id: string,
  ): Promise<Campaign | null> {
    const { data, error } = await this.client
      .from("campaign_deliveries")
      .select("*")
      .eq("id", id)
      .eq("organization_id", user.orgId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (error) {
      if (["PGRST205", "42P01"].includes(error.code))
        throw new AppError(
          "Campaign delivery update is not installed on this deployment yet.",
          503,
        );
      throw new AppError(
        "Could not load delivery state. Your campaign is saved.",
        503,
      );
    }
    return data;
  }
  async page(
    user: Pick<Viewer, "orgId" | "id">,
    id: string,
    page = 0,
    search = "",
    filter = "all",
  ) {
    const result = await this.command("snapshot", id, user, {
      page,
      search,
      filter,
    });
    return result as {
      campaign: Campaign;
      recipients: Recipient[];
      counts: Record<string, number>;
      total: number;
    };
  }
  async claim(): Promise<Campaign | null> {
    const { data, error } = await this.client.rpc("campaign_claim");
    if (error) {
      if (["PGRST202", "42P01", "42883"].includes(error.code)) return null; // Existing jobs remain available before migration rollout.
      throw new Error("Campaign queue is unavailable.", { cause: error });
    }
    return data;
  }
}
