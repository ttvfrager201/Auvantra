/** Opt-in verification of an existing authorized job. No Gmail execution or source writes. */
import { liveTestIdentity } from "./lib/live-test-identity";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  workerDatabase,
  workflowServices,
} from "../src/lib/workflows/services";
import { prepareLeadPreview } from "../src/lib/lead-preview";
import { sheetValuePages } from "../src/lib/retrieval-capabilities";
import { getComposio } from "../src/lib/composio";
import type { Job } from "../src/lib/jobs/schema";
import type { Run } from "../src/lib/workflows/store";
const spreadsheetId = process.env.AGENTOS_TEST_SPREADSHEET_ID || "";
const sheetName =
  process.env.AGENTOS_TEST_SHEET_NAME || "outreach_leads_1355.csv";
let destination = "";
async function main() {
  if (!process.argv.includes("--live-reads"))
    throw new Error(
      "Pass --live-reads. This verifier permits only sheet metadata and values reads.",
    );
  const identity = liveTestIdentity();
  if (!/^[A-Za-z0-9_-]{10,150}$/.test(spreadsheetId))
    throw new Error(
      "Set AGENTOS_TEST_SPREADSHEET_ID to the explicitly authorized test spreadsheet.",
    );
  destination = `.data/sheets-verification/${identity.orgId}/${identity.userId}/${spreadsheetId}`;
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  const database = workerDatabase();
  const result = await database
    .from("ai_jobs")
    .select("*")
    .eq("organization_id", identity.orgId)
    .eq("user_id", identity.userId)
    .eq("employee_id", identity.employeeId)
    .ilike("objective", `%${spreadsheetId}%`)
    .order("created_at", { ascending: false })
    .limit(1)
    .single();
  if (result.error || !result.data)
    throw new Error("No saved authorized job matches the exact spreadsheet.");
  const job = result.data as Job;
  const services = workflowServices(database);
  const user = await services.identity({
    id: job.id,
    org_id: job.organization_id,
    user_id: job.user_id,
  } as Run);
  await services.employee(user, job.employee_id, 1);
  const tools = await getComposio().tools.getRawComposioTools(
    { toolkits: ["googlesheets"], limit: 1000 },
    undefined,
    { signal: AbortSignal.timeout(20000) },
  );
  const allow = new Set([
    "GOOGLESHEETS_GET_SHEET_NAMES",
    "GOOGLESHEETS_GET_SPREADSHEET_INFO",
    "GOOGLESHEETS_VALUES_GET",
  ]);
  const receipts: {
    tool: string;
    args: Record<string, unknown>;
    output: Record<string, unknown>;
  }[] = [];
  const run = async (
    slug: string,
    args: Record<string, unknown>,
    label: string,
  ) => {
    if (!allow.has(slug) || !tools.some((t) => t.slug === slug))
      throw new Error("Unverified read capability");
    const step = {
      name: "Read-only spreadsheet verification",
      employeeId: job.employee_id,
      toolkit: "googlesheets",
      tool: slug,
      instruction: "Read only the requested spreadsheet range",
      arguments: args,
      approval: false,
    };
    const signal = AbortSignal.timeout(45000);
    const action = await services.prepare(user, step, {}, signal);
    if (action.write || action.toolkit !== "googlesheets")
      throw new Error("Write execution is forbidden in this verifier");
    await services.authorize(user, step, action, signal, job.definition);
    const savedPath = `${destination}/${label}.json`;
    const prior =
      process.argv.includes("--resume") && existsSync(savedPath)
        ? JSON.parse(readFileSync(savedPath, "utf8"))
        : undefined;
    const reuse =
      prior?.tool === slug &&
      JSON.stringify(prior.args) === JSON.stringify(args) &&
      prior.output?.evidence?.accountId === action.accountId &&
      prior.output?.evidence?.version === action.version &&
      Date.now() - Date.parse(prior.output.checkedAt) < 15 * 60 * 1000;
    let output: Record<string, unknown>;
    if (reuse) output = prior.output;
    else {
      let lastError: unknown;
      let confirmed: Record<string, unknown> | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          confirmed = (await services.execute(
            user,
            action,
            AbortSignal.timeout(45000),
          )) as Record<string, unknown>;
          break;
        } catch (error) {
          lastError = error;
          if (
            !(error instanceof Error) ||
            !/rate.limit/i.test(error.message) ||
            attempt === 2
          )
            throw error;
          console.log(
            JSON.stringify({
              phase: "rate_limit_wait",
              range: args.range,
              waitMs: 60000,
              attempt: attempt + 1,
            }),
          );
          await delay(60000);
          await services.authorize(
            user,
            step,
            action,
            AbortSignal.timeout(45000),
            job.definition,
          );
        }
      }
      if (!confirmed) throw lastError;
      output = confirmed;
    }
    if (output.successful !== true || output.truncated)
      throw new Error("No complete successful read receipt");
    const receipt = { tool: slug, args, output };
    writeFileSync(`${destination}/${label}.json`, JSON.stringify(receipt), {
      mode: 0o600,
    });
    receipts.push(receipt);
    console.log(
      JSON.stringify({
        tool: slug,
        range: args.range,
        logId: output.logId,
        successful: true,
      }),
    );
    return output;
  };
  const names = await run(
    "GOOGLESHEETS_GET_SHEET_NAMES",
    { spreadsheet_id: spreadsheetId },
    "worksheet-names",
  );
  if (
    !(names.data as { sheet_names?: string[] }).sheet_names?.includes(sheetName)
  )
    throw new Error("Exact worksheet was not discovered");
  const metadata = await run(
    "GOOGLESHEETS_GET_SPREADSHEET_INFO",
    {
      spreadsheet_id: spreadsheetId,
      fields: "spreadsheetId,spreadsheetUrl,sheets.properties",
    },
    "metadata",
  );
  const sheet = (
    metadata.data as {
      sheets?: {
        properties?: { title?: string; gridProperties?: { rowCount?: number } };
      }[];
    }
  ).sheets?.find((s) => s.properties?.title === sheetName);
  const gridRowCount = sheet?.properties?.gridProperties?.rowCount;
  if (!gridRowCount || gridRowCount > 10000)
    throw new Error("Unverified or excessive worksheet bounds");
  const pages: ReturnType<typeof sheetValuePages> = [];
  const read = async (start: number, end: number) => {
    const range = `'${sheetName}'!A${start}:J${end}`;
    const output = await run(
      "GOOGLESHEETS_VALUES_GET",
      {
        spreadsheet_id: spreadsheetId,
        range,
        major_dimension: "ROWS",
        value_render_option: "FORMATTED_VALUE",
      },
      `rows-${start}-${end}`,
    );
    const found = sheetValuePages(output.data);
    if (
      found.length !== 1 ||
      found[0].range.replace(/^'|'(?=!)/g, "").replaceAll("''", "'") !==
        range.replace(/^'|'(?=!)/g, "").replaceAll("''", "'")
    )
      throw new Error("Provider did not confirm the exact requested range");
    pages.push(...found);
  };
  await read(1, 4);
  for (let start = 5; start <= gridRowCount; start += 75) {
    const ranges = [start, start + 25, start + 50].filter(
      (n) => n <= gridRowCount,
    );
    const batch = await Promise.allSettled(
      ranges.map((n) => read(n, Math.min(n + 24, gridRowCount))),
    );
    for (const r of batch) if (r.status === "rejected") throw r.reason;
  }
  pages.sort(
    (a, b) =>
      Number(a.range.match(/!A(\d+)/)?.[1]) -
      Number(b.range.match(/!A(\d+)/)?.[1]),
  );
  const preview = prepareLeadPreview({
    spreadsheetId,
    sheetName,
    pages,
    gridRowCount,
  });
  if (!preview.complete) throw new Error("Unscanned worksheet rows remain");
  writeFileSync(
    `${destination}/preview.json`,
    JSON.stringify(preview, null, 2),
    { mode: 0o600 },
  );
  const escape = (s: unknown) =>
    String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Lead campaign review — no emails sent</title><style>body{font:16px system-ui;max-width:1000px;margin:40px auto;padding:0 20px}article{border:1px solid #ccc;border-radius:10px;padding:20px;margin:20px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere}summary{cursor:pointer}.issues{color:#a12}</style><h1>Lead campaign preview</h1><p>Read-only verification. No emails sent. ${preview.counts.valid} eligible for review; ${preview.counts.excluded} excluded; ${preview.counts.populated} populated rows.</p><ul>${preview.blockers.map((b) => `<li>${escape(b)}</li>`).join("")}</ul>${preview.records.map((r) => `<article><h2>Row ${r.row}: ${escape(r.business)}</h2><p>To: ${escape(r.recipient)}</p><p class="issues">${escape(r.issues.join(", ") || "Eligible for review; not authorized to send")}</p><details><summary>Exact subject and body</summary><h3>${escape(r.subject)}</h3><pre>${escape(r.body)}</pre></details></article>`).join("")}</html>`;
  writeFileSync(`${destination}/preview.html`, html, { mode: 0o600 });
  const report = {
    spreadsheetId,
    sheetName,
    gridRowCount,
    counts: preview.counts,
    complete: preview.complete,
    sent: 0,
    gmailCalls: 0,
    blockers: preview.blockers,
    manifestHash: createHash("sha256")
      .update(JSON.stringify(preview))
      .digest("hex"),
    receipts: receipts.map((r) => ({
      tool: r.tool,
      range: r.args.range,
      logId: r.output.logId,
      checkedAt: r.output.checkedAt,
    })),
    exclusionReasons: preview.records.reduce(
      (a, r) => {
        for (const issue of r.issues) a[issue] = (a[issue] || 0) + 1;
        return a;
      },
      {} as Record<string, number>,
    ),
  };
  writeFileSync(`${destination}/report.json`, JSON.stringify(report, null, 2), {
    mode: 0o600,
  });
  console.log(JSON.stringify(report));
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
