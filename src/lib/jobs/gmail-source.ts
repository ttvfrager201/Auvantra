import { WorkflowFault } from "../workflows/engine";
import { verifiedReads } from "../workflows/receipts";
import { canonical } from "../workflows/store";
import { gmailReplyEvidence } from "../workflows/evidence";
import type { Action, Step } from "../workflows/schema";
import type { Job, JobStep } from "./schema";

type Row = Record<string, unknown>;
const row = (v: unknown): Row =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
const str = (...values: unknown[]) =>
  values.find((v) => typeof v === "string" && v.trim()) as string | undefined;
export function address(value: unknown) {
  return typeof value === "string"
    ? value.match(/[^\s<>"(),;]+@[^\s<>"(),;]+/)?.[0].toLowerCase()
    : undefined;
}
export function sourceIdentity(value: unknown) {
  const v = row(value);
  const headers = row(v.payload).headers ?? v.headers;
  const header = (name: string) =>
    Array.isArray(headers)
      ? headers.find(
          (h) => typeof h?.name === "string" && h.name.toLowerCase() === name,
        )?.value
      : undefined;
  return {
    messageId: str(v.messageId, v.message_id, v.id),
    threadId: str(v.threadId, v.thread_id),
    sender: str(v.sender, v.from, header("from")),
    subject: str(v.subject, header("subject")),
  };
}
export function messageText(value: unknown): string {
  const v = row(value);
  const direct = str(
    v.messageText,
    v.message_text,
    v.text,
    v.textBody,
    v.text_body,
    typeof v.body === "string" ? v.body : undefined,
  );
  if (direct) return direct;
  const mime = (node: unknown, depth = 0): string => {
    if (depth > 16) return "";
    const p = row(node);
    if (p.filename) return "";
    const body = row(p.body);
    if (
      (!p.mimeType || p.mimeType === "text/plain") &&
      typeof body.data === "string"
    )
      return Buffer.from(body.data, "base64url").toString("utf8");
    return Array.isArray(p.parts)
      ? p.parts
          .map((part) => mime(part, depth + 1))
          .filter(Boolean)
          .join("\n")
      : "";
  };
  return mime(v.payload ?? v);
}
/** Webhook data is a bounded observation, never a successful read receipt. */
export function gmailEvent(input: unknown, accountId: string, eventId: string) {
  return {
    ...sourceIdentity(input),
    accountId,
    eventId,
    attribution: "verified_composio_trigger",
    bodyPreview:
      messageText(input).slice(0, 1200) ||
      str(row(input).snippet, row(row(input).preview).body)?.slice(0, 1200),
  };
}
export function eventSource(job: Job) {
  return sourceIdentity(row(job.input).gmailSource ?? job.input);
}
/** A thread-only trigger may identify one source by its observed sender and subject. */
export function verifiedSource(job: Job, action: Action, history: JobStep[]) {
  const evidence = gmailReplyEvidence(action, history);
  if (
    evidence.source ||
    !/multiple retrieved messages/.test(evidence.error || "")
  )
    return evidence;
  const event = eventSource(job);
  if (
    !event.threadId ||
    !event.sender ||
    action.args.thread_id !== event.threadId
  )
    return evidence;
  const matches = new Map<
    string,
    NonNullable<ReturnType<typeof gmailReplyEvidence>["source"]>
  >();
  for (const read of verifiedReads(history, "gmail", action.accountId)) {
    const messages = row(read.output?.data).normalizedMessages;
    if (!Array.isArray(messages)) continue;
    for (const message of messages) {
      const identity = sourceIdentity(message);
      if (
        !identity.messageId ||
        identity.threadId !== event.threadId ||
        address(identity.sender) !== address(event.sender) ||
        (event.subject && identity.subject !== event.subject)
      )
        continue;
      const exact = gmailReplyEvidence(
        { ...action, args: { ...action.args, message_id: identity.messageId } },
        history,
      ).source;
      if (exact) matches.set(exact.messageId, exact);
    }
  }
  return matches.size === 1 ? { source: [...matches.values()][0] } : evidence;
}
export function prerequisite(
  job: Job,
  history: JobStep[],
  proposed?: Action,
): Step | undefined {
  if (proposed && (!proposed.write || proposed.toolkit !== "gmail")) return;
  const account = job.definition.accounts.find((a) => a.toolkit === "gmail");
  if (!account) return;
  const event = eventSource(job);
  const observedAccount = row(row(job.input).gmailSource).accountId;
  if (observedAccount && observedAccount !== account.accountId)
    throw new WorkflowFault(
      "The Gmail event belongs to a different connected account.",
      false,
      true,
    );
  const source = proposed
    ? {
        messageId: str(
          proposed.args.message_id,
          proposed.args.messageId,
          proposed.args.in_reply_to,
          event.messageId,
        ),
        threadId: str(
          proposed.args.thread_id,
          proposed.args.threadId,
          event.threadId,
        ),
      }
    : event;
  if (
    proposed &&
    ((event.messageId && source.messageId !== event.messageId) ||
      (event.threadId && source.threadId !== event.threadId))
  )
    throw new WorkflowFault(
      "The proposed reply does not target the triggering message and thread.",
      false,
      true,
    );
  if (!source.messageId && !source.threadId) return;
  if (!proposed && !event.sender && !event.threadId) return;
  const probe = {
    tool: "GMAIL_REPLY_TO_THREAD",
    version: "probe",
    write: true,
    approval: true,
    toolkit: "gmail",
    accountId: account.accountId,
    args: { message_id: source.messageId, thread_id: source.threadId },
  } as Action;
  if (verifiedSource(job, probe, history).source) return;
  const tool = source.messageId
    ? "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID"
    : "GMAIL_FETCH_MESSAGE_BY_THREAD_ID";
  const args = source.messageId
    ? { message_id: source.messageId, format: "full", user_id: "me" }
    : { thread_id: source.threadId, user_id: "me" };
  const attempts = history.filter(
    (h) =>
      h.step?.tool === tool && canonical(h.step.arguments) === canonical(args),
  );
  if (
    attempts.length >= 2 ||
    attempts.some((h) => h.output?.successful === true)
  )
    throw new WorkflowFault(
      "Gmail source retrieval did not establish the exact message content. " +
        (attempts.at(-1)?.error ||
          "Inspect the saved receipt before retrying."),
      false,
      true,
    );
  return {
    name: "Retrieve original email",
    employeeId: job.employee_id,
    toolkit: "gmail",
    tool,
    arguments: args,
    approval: false,
    instruction:
      "Retrieve the original source email in full. Trigger content is only an observation; do not reply until this read is saved.",
  };
}
export function gradeFrom(source: Row) {
  const text = messageText(source);
  // Quoted history cannot supply the current message's grade.
  const current = text.split(
    /\n\s*(?:On .+wrote:|>|-----Original Message-----)/,
  )[0];
  const grades = [
    ...new Set(
      [...current.matchAll(/\b(\d{1,3}(?:\.\d+)?)\s*%/g)].map((m) =>
        Number(m[1]),
      ),
    ),
  ];
  return grades.length === 1 && grades[0] >= 0 && grades[0] <= 100
    ? grades[0]
    : undefined;
}
export function validateSourceReply(job: Job, action: Action, source: Row) {
  const actual = sourceIdentity(source);
  const event = eventSource(job);
  if (
    (event.messageId && actual.messageId !== event.messageId) ||
    (event.threadId && actual.threadId !== event.threadId) ||
    (event.sender && address(event.sender) !== address(actual.sender))
  )
    throw new WorkflowFault(
      "The retrieved email does not match the triggering message, thread or sender.",
      false,
      true,
    );
  const sender = address(actual.sender);
  const to =
    action.args.to ?? action.args.recipient_email ?? action.args.recipient;
  if (
    !sender ||
    typeof to !== "string" ||
    to.trim().toLowerCase() !== sender ||
    [action.args.cc, action.args.bcc, action.args.extra_recipients].some(
      (v) => v && (!Array.isArray(v) || v.length > 0),
    )
  )
    throw new WorkflowFault(
      "The reply recipient must match the verified source sender.",
      false,
      true,
    );
  const requested =
    job.objective.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  if (requested.length && !requested.some((a) => a.toLowerCase() === sender))
    throw new WorkflowFault(
      "This email is unrelated to the sender requested by the job.",
      false,
      true,
    );
  if (/grade|percentage/i.test(job.objective)) {
    const grade = gradeFrom(source);
    if (grade === undefined)
      throw new WorkflowFault(
        "The retrieved source has no unambiguous percentage grade. Review the email before preparing a reply.",
        false,
        true,
      );
    const body =
      str(
        action.args.message_body,
        action.args.body,
        action.args.message,
        action.args.text,
      ) || "";
    const claimed = [...body.matchAll(/\b(\d{1,3}(?:\.\d+)?)\s*%/g)];
    if (
      claimed.some(
        (m) =>
          Number(m[1]) !== grade &&
          !(
            Number(m[1]) === 80 &&
            /threshold|cutoff|above|below|at least|target/i.test(
              body.slice(Math.max(0, (m.index || 0) - 30), m.index),
            )
          ),
      )
    )
      throw new WorkflowFault(
        "The reply grade must match the percentage extracted from the retrieved source email.",
        false,
        true,
      );
    if (
      /80\s*%/.test(job.objective) &&
      ((grade < 80 &&
        /congratulat|excellent result|above (?:the )?80/i.test(body)) ||
        (grade >= 80 && /below (?:the )?80|failed/i.test(body)))
    )
      throw new WorkflowFault(
        "The reply conflicts with the 80% threshold (80% counts as meeting the threshold).",
        false,
        true,
      );
  }
}

/** Add decoded, bounded content while preserving the original provider payload and receipt. */
export function normalizeGmailRead(output: unknown) {
  const result = row(output);
  if (result.successful !== true || result.truncated) return output;
  const messages: Row[] = [];
  const visit = (value: unknown, depth = 0) => {
    if (
      !value ||
      typeof value !== "object" ||
      depth > 16 ||
      messages.length >= 100
    )
      return;
    if (Array.isArray(value)) {
      value.forEach((v) => visit(v, depth + 1));
      return;
    }
    const identity = sourceIdentity(value);
    const text = messageText(value);
    if (identity.messageId && identity.threadId && text)
      messages.push({
        ...identity,
        messageText: text.slice(0, 24000),
        contentPartial: text.length > 24000,
      });
    Object.values(row(value)).forEach((v) => visit(v, depth + 1));
  };
  visit(result.data);
  // Partial normalized content must never grant full-content evidence.
  if (messages.some((m) => m.contentPartial))
    return { ...result, truncated: true };
  const data = {
    ...(Array.isArray(result.data)
      ? { provider: result.data }
      : row(result.data)),
    normalizedMessages: messages,
  };
  return JSON.stringify(data).length <= 95000
    ? { ...result, data }
    : { ...result, truncated: true };
}
