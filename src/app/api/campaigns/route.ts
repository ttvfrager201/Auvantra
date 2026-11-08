import { bulkCampaignBlockedMessage } from "@/lib/mail-capability-policy";
import { z } from "zod";
import { requireViewer, AppError, rateLimit } from "@/lib/auth";
import { trustedRequestOrigin } from "@/lib/request-origin";
import { readWorkflowBody } from "@/lib/workflows/http";
import { workerDatabase } from "@/lib/workflows/services";
import { JobStore } from "@/lib/jobs/store";
import { campaignFromObservations } from "@/lib/sheet-evidence";
import { CampaignStore } from "@/lib/campaigns/store";
import {
  fingerprint,
  setupSchema,
  buildRecipients,
  publicUnsubscribeBase,
} from "@/lib/campaigns/model";
import { initialChecks } from "@/lib/campaigns/engine";
import { jobConnections } from "@/lib/jobs/connections";
export const runtime = "nodejs";
const command = z
  .object({
    id: z.uuid(),
    action: z.enum([
      "load",
      "setup",
      "check",
      "approve",
      "edit",
      "pause",
      "resume",
      "cancel",
    ]),
    expectedHash: z.string().max(64).optional(),
    setup: setupSchema.optional(),
    row: z.number().int().positive().optional(),
    subject: z
      .string()
      .trim()
      .min(1)
      .max(998)
      .refine((s) => !/[\r\n]/.test(s))
      .optional(),
    body: z.string().min(1).max(100000).optional(),
    page: z.number().int().min(0).max(500).default(0),
    search: z.string().max(200).default(""),
    filter: z
      .enum([
        "all",
        "pending",
        "excluded",
        "skipped",
        "sent",
        "uncertain",
        "failed",
        "verifying",
      ])
      .default("all"),
  })
  .strict();
export async function POST(request: Request) {
  try {
    if (!trustedRequestOrigin(request, process.env.APP_URL))
      throw new AppError("Request origin is not allowed.", 403);
    const user = await requireViewer(true);
    rateLimit("campaign:" + user.id, 120);
    const body = command.parse(
        JSON.parse(await readWorkflowBody(request, 2000000)),
      ),
      database = workerDatabase(),
      jobs = new JobStore(database),
      job = await jobs.get(user, body.id),
      store = new CampaignStore(database);
    if (["setup", "check", "approve", "resume", "edit"].includes(body.action))
      throw new AppError(bulkCampaignBlockedMessage, 403);
    let campaign = await store.get(user, job.id);
    if (!campaign) throw new AppError(bulkCampaignBlockedMessage, 403);
    if (!campaign) {
      const preview = campaignFromObservations(await jobs.history(job));
      if (!preview?.complete)
        throw new AppError(
          "Finish preparing the complete campaign first.",
          409,
        );
      await store.command("create", job.id, user, {
        records: preview.records,
        sourceHash: fingerprint(preview.records),
        checks: initialChecks(),
      });
      campaign = (await store.get(user, job.id))!;
    }
    if (body.action === "setup") {
      if (!body.setup)
        throw new AppError("Complete the sender setup form.", 400);
      const accounts = await jobConnections(user, job.employee_id);
      if (
        !accounts.some(
          (a) =>
            a.accountId === body.setup!.accountId &&
            a.toolkit === body.setup!.toolkit &&
            !["block", "read"].includes(a.mode),
        )
      )
        throw new AppError(
          "Choose a connected account this employee may use to send.",
          409,
        );
      // Reconstruct immutable source server-side; the client cannot replace recipients.
      const { data, error } = await database
        .from("campaign_deliveries")
        .select("source")
        .eq("id", job.id)
        .eq("organization_id", user.orgId)
        .eq("user_id", user.id)
        .single();
      if (error)
        throw new AppError("Your saved campaign could not be read.", 503);
      const recipients = buildRecipients(
        data.source,
        body.setup,
        user.orgId,
        publicUnsubscribeBase(),
        process.env.CAMPAIGN_UNSUBSCRIBE_SECRET || "",
      );
      await store.command("configure", job.id, user, {
        setup: body.setup,
        recipients,
        checks: initialChecks(),
      });
    } else if (body.action === "check")
      await store.command("check", job.id, user, { checks: initialChecks() });
    else if (body.action === "approve")
      await store.command("approve", job.id, user, {
        expectedHash: body.expectedHash,
      });
    else if (body.action === "edit") {
      if (!body.row || !body.subject || !body.body)
        throw new AppError("Provide a subject and message.", 400);
      const { data: original } = await database
        .from("campaign_recipients")
        .select("body")
        .eq("campaign_id", job.id)
        .eq("row", body.row)
        .single();
      const footer = original?.body.slice(
        original.body.lastIndexOf("\n\n---\n"),
      );
      if (
        !footer ||
        !footer.includes("/unsubscribe/") ||
        !body.body.endsWith(footer)
      )
        throw new AppError(
          "Keep the business address and unsubscribe footer at the end of this message.",
          400,
        );
      await store.command("edit", job.id, user, {
        expectedHash: body.expectedHash,
        row: body.row,
        subject: body.subject,
        body: body.body,
      });
    } else if (["pause", "resume", "cancel"].includes(body.action))
      await store.command(body.action, job.id, user);
    const snapshot = await store.page(
      user,
      job.id,
      body.page,
      body.search,
      body.filter,
    );
    return Response.json(
      {
        ...snapshot,
        accounts: (await jobConnections(user, job.employee_id)).filter(
          (a) =>
            a.toolkit === "gmail" &&
            !["block", "read"].includes(a.mode) &&
            job.definition.accounts.some((j) => j.accountId === a.accountId),
        ),
        providerNotice:
          "Gmail sends individually within a conservative platform allowance of at most 100 recipients per rolling day. Recent activity and each recipient's sent history are checked; Google may impose lower limits. Provider rejections pause or defer delivery. A 1,355-recipient campaign will take multiple days. No account rotation.",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof z.ZodError
            ? "Complete the sender details and required confirmations, using valid email addresses and a daily allowance between 1 and 100."
            : error instanceof Error
              ? error.message
              : "Delivery request failed",
      },
      { status: error instanceof AppError ? error.status : 400 },
    );
  }
}
