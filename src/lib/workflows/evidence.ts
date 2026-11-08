import { objectiveEvidenceError } from "../objective-evidence";
import { leadCampaignObjective } from "../lead-preview";
import { needsSheetValues } from "../retrieval-capabilities";
import { verifiedSheetPages } from "../sheet-evidence";
import type { Definition } from "./schema";

import { verifiedReads, type SavedObservation } from "./receipts";
import type { Action } from "./schema";

type Observation = SavedObservation;

/** Message IDs and snippets prove discovery, not that a message was read. */
export function gmailContentEvidence(observations: Observation[]) {
  const discovered = new Set<string>();
  const retrieved = new Set<string>();
  let emptySearch = false;
  function hasBody(value: unknown, depth = 0, encodedBody = false): boolean {
    if (!value || typeof value !== "object" || depth > 16) return false;
    if (Array.isArray(value)) return value.some((v) => hasBody(v, depth + 1));
    const row = value as Record<string, unknown>;
    if (
      depth > 0 &&
      [row.messageId, row.message_id, row.id].some((v) => typeof v === "string")
    )
      return false;
    return Object.entries(value).some(([key, v]) =>
      key === "preview" || key === "snippet"
        ? false
        : /^(body|text|messageText|message_text|textBody|text_body|htmlBody|html_body)$/.test(
              key,
            )
          ? typeof v === "string"
            ? v.trim().length > 0
            : hasBody(v, depth + 1, key === "body")
          : (encodedBody &&
              key === "data" &&
              typeof v === "string" &&
              v.length > 0) ||
            hasBody(v, depth + 1),
    );
  }
  function visit(value: unknown, depth = 0) {
    if (!value || typeof value !== "object" || depth > 16) return;
    if (Array.isArray(value)) {
      value.forEach((v) => visit(v, depth + 1));
      return;
    }
    const row = value as Record<string, unknown>;
    if (
      row.resultSizeEstimate === 0 ||
      [row.messages, row.emails].some((v) => Array.isArray(v) && v.length === 0)
    )
      emptySearch = true;
    const id = row.messageId ?? row.message_id ?? row.id;
    if (typeof id === "string" && id) {
      discovered.add(id);
      if (hasBody(row)) retrieved.add(id);
    }
    Object.values(row).forEach((v) => visit(v, depth + 1));
  }
  for (const observation of verifiedReads(observations, "gmail")) {
    visit(observation.output?.data);
  }
  return {
    emptySearch,
    discovered: [...discovered],
    retrieved: [...retrieved],
    missing: [...discovered].filter((id) => !retrieved.has(id)),
  };
}

export function needsEmailContents(definition: Definition) {
  const objective = definition.originalObjective || definition.purpose;
  if (
    leadCampaignObjective(objective) &&
    !/incoming|received|reply to|emails? from/i.test(objective)
  )
    return false;
  return (
    definition.steps.some((s) => s.toolkit === "gmail") &&
    /grade|percentage|analy[sz]|summari[sz]|respond|reply|question|urgent|content/i.test(
      [
        definition.purpose,
        definition.originalObjective,
        ...definition.instructions,
        ...definition.steps.map((s) => s.instruction),
      ].join(" "),
    )
  );
}

export function completionEvidenceError(
  definition: Definition,
  observations: Observation[],
) {
  if (
    !observations.some(
      (o) => o.output?.successful === true && !o.output.truncated,
    )
  )
    return "No app has confirmed a retrieval or action yet. Alex must access the connected app before reporting completion.";
  const objectiveError = objectiveEvidenceError(
    definition.originalObjective || definition.purpose,
    observations,
  );
  if (objectiveError) return objectiveError;
  if (
    needsSheetValues(definition.originalObjective || definition.purpose) &&
    !verifiedSheetPages(observations).length
  )
    return "Spreadsheet metadata and downloads do not prove cell contents. Use a successful bounded cell-values read before reporting completion.";
  if (
    needsEmailContents(definition) &&
    gmailContentEvidence(observations).missing.length
  )
    return "Alex found email references but has not retrieved their contents. Fetch the matching messages before analyzing or replying.";
  if (needsEmailContents(definition)) {
    const evidence = gmailContentEvidence(observations);
    if (!evidence.retrieved.length && !evidence.emptySearch)
      return "Gmail has not returned message contents or a confirmed empty search. Alex cannot report this email job as finished yet.";
  }
}

/** Validate only the exact source of this reply, not every search hit in the run. */
export function gmailReplyEvidence(
  action: Action,
  observations: Observation[],
) {
  const message =
    action.args.message_id ?? action.args.messageId ?? action.args.in_reply_to;
  const thread = action.args.thread_id ?? action.args.threadId;
  if (typeof message !== "string" && typeof thread !== "string")
    return {
      error:
        "The outgoing reply has no source message or thread ID. Bind it to a retrieved email before requesting approval.",
    };
  const matches: {
    messageId: string;
    threadId?: string;
    data: Record<string, unknown>;
    position?: number;
  }[] = [];
  function visit(value: unknown, observation: Observation, depth = 0) {
    if (!value || typeof value !== "object" || depth > 16) return;
    if (Array.isArray(value)) {
      value.forEach((v) => visit(v, observation, depth + 1));
      return;
    }
    const row = value as Record<string, unknown>;
    const id = row.messageId ?? row.message_id ?? row.id;
    const threadId = row.threadId ?? row.thread_id;
    // A separate per-record receipt prevents another message's content granting evidence.
    const readable =
      typeof id === "string" &&
      gmailContentEvidence([
        { action: observation.action, output: { successful: true, data: row } },
      ]).retrieved.includes(id);
    if (
      readable &&
      typeof threadId === "string" &&
      (typeof message === "string" ? id === message : threadId === thread) &&
      (typeof thread !== "string" || threadId === thread)
    )
      matches.push({
        messageId: id as string,
        threadId: typeof threadId === "string" ? threadId : undefined,
        data: row,
        position: observation.position,
      });
    Object.values(row).forEach((v) => visit(v, observation, depth + 1));
  }
  for (const observation of verifiedReads(
    observations,
    "gmail",
    action.accountId,
  ))
    visit(observation.output?.data, observation);
  if (!matches.length)
    return {
      error:
        "The source email for this reply has no successful saved content retrieval on the selected account. Retrieve that message's full content before preparing an outgoing action.",
    };
  const sources = [...new Map(matches.map((m) => [m.messageId, m])).values()];
  if (sources.length !== 1)
    return {
      error:
        "This thread contains multiple retrieved messages. Bind the reply to one source message ID.",
    };
  return { source: sources[0] };
}
