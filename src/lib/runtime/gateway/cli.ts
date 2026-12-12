import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { z } from "zod";
import { pgDb } from "../db";
import type { Lease } from "../store";
import { configuration, budgetSchema, loadPolicy } from "./policy";
import { chat } from "./chat";
import { openRouterTransport } from "./openrouter";
import { margin } from "./margin";
const env = (key: string) => z.string().min(1).parse(process.env[key]);
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));
async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "validate" && args.length === 1) {
    const schema = z.strictObject({
      version: z.number().int().positive(),
      policy: configuration,
      budgets: budgetSchema,
    });
    const { version, policy } = schema.parse(await json(args[0]));
    console.log(
      "Validated routing policy version",
      version,
      "and pricing version",
      policy.pricingVersion,
    );
    return;
  }
  if (
    mode === "contract" &&
    (args.length !== 2 ||
      args[0] !== "--cap-micros" ||
      !/^\d+$/.test(args[1]) ||
      !Number.isSafeInteger(+args[1]) ||
      +args[1] <= 0)
  )
    throw new Error("An explicit positive integer --cap-micros is required");
  if (!["margin", "contract", "validate"].includes(mode))
    throw new Error("Unknown command");
  const url = new URL(env("RUNTIME_DATABASE_URL"));
  if (
    mode === "contract" &&
    (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.search ||
      !["postgres:", "postgresql:"].includes(url.protocol))
  )
    throw new Error(
      "The spending contract test requires a dedicated loopback database",
    );
  const pool = new Pool({ connectionString: url.href, max: 2 });
  try {
    if (mode === "margin") {
      if (args.length !== 1)
        throw new Error("Supply a financial statement JSON path");
      const financials = await json(args[0]);
      const report = await pgDb(pool).transaction(async (tx) => {
        await tx.query("set transaction read only");
        await tx.query("set local row_security=off");
        return margin(tx, financials);
      });
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    const org = z.uuid().parse(env("RUNTIME_ORG_ID")),
      db = pgDb(pool, z.uuid().parse(env("RUNTIME_MEMBER_ID")));
    const policy = await loadPolicy(db, org);
    if (mode === "validate") {
      console.log("Validated installed policy version", policy.version);
      return;
    }
    const [lease] = await db.query<Lease>(
      `select * from public.rt_runs where org_id=$1 and id=$2 and lease_owner=$3
      and request_key='openrouter-contract' and status='running' and lease_until>clock_timestamp()`,
      [org, z.uuid().parse(env("RUNTIME_RUN_ID")), env("RUNTIME_WORKER")],
    );
    if (!lease)
      throw new Error(
        "An active dedicated contract run and contract step are required",
      );
    const cap = Number(args[1]);
    const result = await chat(
      {
        db,
        lease,
        node: "contract",
        capMicros: cap,
        singleAttempt: true,
        transport: openRouterTransport(env("OPENROUTER_API_KEY")),
      },
      {
        operation: "openrouter-contract",
        risk: "low",
        purpose: "extract",
        messages: [
          { role: "user", content: "Return an object with ok equal to true." },
        ],
        schema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
          additionalProperties: false,
        },
      },
    );
    if (
      !result.model ||
      !result.executionId ||
      result.costProvenance !== "reported" ||
      result.usage.input === null ||
      result.usage.output === null ||
      result.costMicros === null ||
      result.costMicros > cap ||
      JSON.parse(result.text).ok !== true
    )
      throw new Error("Contract evidence incomplete or cost exceeded cap");
    console.log("Contract response validated; attempt", result.attemptId);
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error(
    "Runtime gateway command failed. Check command arguments, configuration, authority and accounting evidence.",
  );
  process.exitCode = 1;
});
