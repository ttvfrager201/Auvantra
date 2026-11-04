import { z } from "zod";
import type { ValuePage } from "./retrieval-capabilities";
export type LeadRecord = {
  row: number;
  business: string;
  recipient: string;
  website: string;
  idea: string;
  status: string;
  subject: string;
  body: string;
  source: string;
  dateAdded: string;
  industry: string;
  issues: string[];
};
export type LeadPreviewInput = {
  spreadsheetId: string;
  sheetName: string;
  pages: ValuePage[];
  gridRowCount: number;
  suppression?: string[];
};
const columns = [
  "Business",
  "Public Email",
  "Website",
  "Personalized Idea",
  "Status",
  "Email Subject",
  "Email Body",
  "Source",
  "Date Added",
  "Industry",
];
const recipientSchema = z.email().max(254);
const norm = (v: unknown) =>
  String(v ?? "")
    .trim()
    .toLowerCase();
export function leadCampaignObjective(objective: string) {
  return (
    /sheet|spreadsheet|worksheet/i.test(objective) &&
    /lead|outreach|campaign|personalized|all.*email/i.test(objective)
  );
}
/** Build a review artifact from successful row reads. Never contacts Gmail or changes the source sheet. */
export function prepareLeadPreview(input: LeadPreviewInput) {
  if (
    !input.spreadsheetId ||
    !input.sheetName ||
    !Number.isInteger(input.gridRowCount) ||
    input.gridRowCount < 1 ||
    input.gridRowCount > 100000
  )
    throw new Error(
      "Verified spreadsheet, worksheet and bounded grid size are required.",
    );
  const cells = new Map<number, unknown[]>();
  const covered = new Set<number>();
  for (const page of input.pages) {
    const match = page.range.match(
      /^(?:'((?:[^']|'')+)'|([^!]+))!\$?A\$?(\d+):\$?J\$?(\d+)$/i,
    );
    if (
      !match ||
      (match[1]?.replaceAll("''", "'") ?? match[2]) !== input.sheetName ||
      page.majorDimension === "COLUMNS"
    )
      throw new Error(
        "Lead preview requires row-major A:J ranges from the verified worksheet.",
      );
    const start = Number(match[3]),
      end = Number(match[4]);
    if (
      end < start ||
      end > input.gridRowCount ||
      end - start >= 100 ||
      page.values.length > end - start + 1
    )
      throw new Error("Read lead rows in bounded batches of at most 100 rows.");
    for (let row = start; row <= end; row++) covered.add(row);
    page.values.forEach((values, i) => {
      const row = start + i;
      const old = cells.get(row);
      if (old && JSON.stringify(old) !== JSON.stringify(values))
        throw new Error(
          "Overlapping reads changed. Refresh the affected source rows before review.",
        );
      cells.set(row, values);
    });
  }
  const header = cells.get(1);
  if (!header || columns.some((name, i) => norm(header[i]) !== norm(name)))
    throw new Error(
      "The verified A:J header does not match the lead columns. Read the header before preparing a preview.",
    );
  const suppressed = new Set((input.suppression || []).map(norm));
  const records: LeadRecord[] = [];
  for (const [row, values] of [...cells.entries()].sort(([a], [b]) => a - b)) {
    if (row === 1 || values.every((v) => !String(v ?? "").trim())) continue;
    const [
      business,
      email,
      website,
      idea,
      status,
      subject,
      body,
      source,
      dateAdded,
      industry,
    ] = columns.map((_, i) => String(values[i] ?? ""));
    const recipient = email.trim().toLowerCase();
    const issues: string[] = [];
    if (!business.trim()) issues.push("missing_business");
    if (!recipient) issues.push("missing_recipient");
    else if (!recipientSchema.safeParse(recipient).success)
      issues.push("invalid_recipient");
    if (!subject.trim()) issues.push("missing_subject");
    if (/[\r\n]/.test(subject)) issues.push("invalid_subject");
    if (!body.trim()) issues.push("missing_body");
    if (/\[(?:truncated|nested data omitted)\]/i.test(subject + body))
      issues.push("partial_content");
    // Opt-out text in the email body is required content, not an opt-out by the recipient.
    if (
      /\b(unsubscribed?|opt(?:ed)?[ -]?out|dnc|do[ -]?not[ -]?(?:contact|email)|suppressed|bounced|complaint)\b/i.test(
        status,
      )
    )
      issues.push("opted_out");
    if (
      /\b(sent|contacted|delivered|replied)\b/i.test(
        status.replace(/\b(?:not contacted|not sent|unsent)\b/gi, ""),
      )
    )
      issues.push("already_contacted");
    if (suppressed.has(recipient)) issues.push("suppressed");
    records.push({
      row,
      business,
      recipient,
      website,
      idea,
      status,
      subject,
      body,
      source,
      dateAdded,
      industry,
      issues,
    });
  }
  const byRecipient = new Map<string, LeadRecord[]>();
  for (const record of records)
    if (record.recipient) {
      const group = byRecipient.get(record.recipient) || [];
      group.push(record);
      byRecipient.set(record.recipient, group);
    }
  for (const group of byRecipient.values()) {
    if (group.length > 1)
      group.forEach((r) => r.issues.push("duplicate_recipient"));
    if (
      group.some((r) =>
        r.issues.some((i) =>
          ["opted_out", "already_contacted", "suppressed"].includes(i),
        ),
      )
    )
      group.forEach((r) => {
        if (!r.issues.includes("recipient_suppressed_by_source"))
          r.issues.push("recipient_suppressed_by_source");
      });
  }
  const missingRanges: { start: number; end: number }[] = [];
  for (let row = 1; row <= input.gridRowCount; row++)
    if (!covered.has(row)) {
      const last = missingRanges.at(-1);
      if (last && last.end === row - 1) last.end = row;
      else missingRanges.push({ start: row, end: row });
    }
  const valid = records.filter((r) => r.issues.length === 0);
  const manifest = {
    spreadsheetId: input.spreadsheetId,
    sheetName: input.sheetName,
    ranges: input.pages.map((p) => p.range),
    records,
  };
  return {
    kind: "lead_campaign_preview" as const,
    ...manifest,
    complete: missingRanges.length === 0,
    missingRanges,
    counts: {
      populated: records.length,
      valid: valid.length,
      excluded: records.length - valid.length,
      duplicate: records.filter((r) => r.issues.includes("duplicate_recipient"))
        .length,
    },
    suppressionChecked: input.suppression !== undefined,
    sendAuthorized: false,
    blockers: [
      ...(missingRanges.length
        ? ["Remaining worksheet ranges have not been read."]
        : []),
      ...(input.suppression === undefined
        ? ["External suppression list has not been verified."]
        : []),
      "Sender identity, applicable commercial-email requirements and current Gmail quota must be verified.",
      "Explicit approval of the complete recipient-by-recipient batch is required. This preview does not send emails.",
    ],
  };
}
