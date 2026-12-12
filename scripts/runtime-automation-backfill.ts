import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { z } from "zod";
import { pgDb } from "../src/lib/runtime/db";
import { backfill, type Source } from "../src/lib/runtime/automations/backfill";
import type { Authority } from "../src/lib/runtime/validator";
import type { Json } from "../src/lib/runtime/effects";
async function main() {
  const args = process.argv.slice(2),
    apply = args.includes("--apply");
  const verify = args.includes("--verify");
  if (apply && verify) throw Error("Verify is read-only");
  const option = (name: string) => {
    const i = args.indexOf(name);
    if (i < 0 || !args[i + 1]) throw new Error("Required " + name);
    return args[i + 1];
  };
  const org = z.uuid().parse(option("--org")),
    user = z.uuid().parse(option("--user"));
  const raw = process.env.RUNTIME_SUPABASE_URL ?? "",
    url = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.search
  )
    throw new Error("Backfill requires a loopback PostgreSQL snapshot");
  const grants = JSON.parse(
    await readFile(option("--authority"), "utf8"),
  ) as Authority & { user: string };
  if (grants.user !== user || grants.org !== org)
    throw new Error("Authority snapshot owner mismatch");
  const pool = new Pool({ connectionString: raw }),
    sqlite = new DatabaseSync(option("--sqlite"), { readOnly: true });
  const sources: Source[] = [],
    add = (
      source: string,
      key: string,
      details: unknown,
      extra: Partial<Source> = {},
    ) =>
      sources.push({
        org,
        user,
        source,
        key,
        details: details as Json,
        ...extra,
      });
  const parse = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);
  const has = (name: string) =>
    !!sqlite
      .prepare("select name from sqlite_master where type='table' and name=?")
      .get(name);
  try {
    sqlite.exec("begin");
    const client = await pool.connect();
    try {
      await client.query("begin isolation level repeatable read read only");
      if (has("wf_versions"))
        for (const w of sqlite
          .prepare(
            "select d.*,v.version as ordinal,v.definition from wf_definitions d join wf_versions v on v.workflow_id=d.id where d.org_id=? and d.user_id=? order by d.id,v.version",
          )
          .all(org, user)) {
          const value = parse(w.definition);
          const binding = has("wf_triggers")
            ? sqlite
                .prepare("select * from wf_triggers where workflow_id=?")
                .get(w.id)
            : undefined;
          add(
            "wf_versions",
            String(w.id) + "/" + w.ordinal,
            { ...w, definition: value, binding: binding ?? null },
            {
              definition: {
                series: String(w.id),
                agent: String(w.employee_id),
                value,
                event: binding
                  ? {
                      kind: "event",
                      account: String(binding.account_id),
                      eventType: String(binding.slug),
                    }
                  : undefined,
              },
            },
          );
        }
      if (has("wf_authorizations"))
        for (const row of sqlite
          .prepare(
            "select a.* from wf_authorizations a join wf_definitions d on d.id=a.workflow_id where d.org_id=? and d.user_id=?",
          )
          .all(org, user))
          add(
            "wf_authorizations",
            JSON.stringify([row.workflow_id, row.version]),
            row,
          );
      for (const table of [
        "wf_runs",
        "wf_approvals",
        "wf_notifications",
        "wf_audit",
      ]) {
        if (!has(table)) continue;
        for (const row of sqlite
          .prepare(
            "select * from " +
              table +
              " where org_id=? and " +
              (table === "wf_audit" ? "actor_id" : "user_id") +
              "=?",
          )
          .all(org, user))
          add(table, String(row.id), row);
      }
      if (has("wf_runs"))
        for (const table of [
          "wf_step_runs",
          "wf_inputs",
          "wf_agent_steps",
          "wf_agent_state",
          "wf_processed_actions",
          "wf_processed_records",
        ]) {
          if (!has(table)) continue;
          for (const row of sqlite
            .prepare(
              "select s.* from " +
                table +
                " s join wf_runs r on r.id=s.run_id where r.org_id=? and r.user_id=?",
            )
            .all(org, user)) {
            const a = parse(row.action),
              output = parse(row.output);
            const key = JSON.stringify([
              row.run_id,
              row.position ?? null,
              row.action_hash ?? null,
              row.account_id ?? null,
              row.record_id ?? null,
            ]);
            add(
              table,
              key,
              {
                ...row,
                action: a ?? null,
                output: output ?? null,
                ...(row.payload ? { payload: parse(row.payload) } : {}),
                ...(row.step ? { step: parse(row.step) } : {}),
              },
              table === "wf_step_runs" &&
                a?.write &&
                ["dispatched", "completed", "failed"].includes(
                  String(row.status),
                )
                ? {
                    effect: {
                      tool: a.tool,
                      account: a.accountId,
                      version: a.version,
                      status:
                        output?.successful === true &&
                        row.status === "completed"
                          ? "succeeded"
                          : "unknown",
                      summary: output ?? null,
                    },
                  }
                : table === "wf_processed_actions" ||
                    table === "wf_processed_records"
                  ? {
                      effect: {
                        status: "unknown",
                        tool: "unrecorded",
                        account:
                          typeof row.account_id === "string"
                            ? row.account_id
                            : undefined,
                      },
                    }
                  : {},
            );
          }
        }
      if (has("app_tool_executions"))
        for (const r of sqlite
          .prepare(
            "select * from app_tool_executions where org_id=? and user_id=?",
          )
          .all(org, user)) {
          const result = parse(r.result);
          add(
            "app_tool_executions",
            String(r.id),
            { status: r.status, created_at: r.created_at },
            {
              effect: {
                tool: "unrecorded",
                status:
                  r.status === "finished" &&
                  result?.successful === true &&
                  !result.outcomeUnknown
                    ? "succeeded"
                    : "unknown",
                summary: result ?? null,
              },
            },
          );
        }
      for (const table of [
        "ai_jobs",
        "ai_job_steps",
        "ai_job_events",
        "ai_job_effects",
        "ai_job_batch_items",
        "ai_job_approval_grants",
      ]) {
        const records = await client.query(
          "select * from public." +
            table +
            " where organization_id=$1 and user_id=$2",
          [org, user],
        );
        for (const r of records.rows) {
          const extra: Partial<Source> = {};
          if (table === "ai_jobs") {
            const binding = (
              await client.query(
                "select * from public.ai_job_trigger_sources where job_id=$1",
                [r.id],
              )
            ).rows[0];
            if (binding) add("ai_job_trigger_sources", String(r.id), binding);
            const definition = {
              ...r.definition,
              ...(r.schedule
                ? { trigger: "scheduled", schedule: r.schedule }
                : {}),
              ...(r.event_instance ? { trigger: "event" } : {}),
            };
            extra.definition = {
              agent: r.employee_id,
              value: definition,
              event: binding
                ? {
                    kind: "event",
                    account: binding.account_id,
                    eventType: binding.slug,
                  }
                : undefined,
            };
          }
          if (table === "ai_job_batch_items")
            extra.effect = {
              account: r.account_id,
              tool: r.tool,
              version: r.version,
              status: r.state === "confirmed" ? "succeeded" : "unknown",
              summary: r.provider_result,
            };
          if (table === "ai_job_effects")
            extra.effect = {
              account: r.account_id,
              tool: "unrecorded",
              status: "unknown",
            };
          if (
            table === "ai_job_steps" &&
            r.action?.write &&
            r.output?.successful === true
          )
            extra.effect = {
              tool: r.action.tool,
              account: r.action.accountId,
              version: r.action.version,
              status: "succeeded",
              summary: r.output,
            };
          add(
            table,
            r.id?.toString() ??
              JSON.stringify([
                r.job_id,
                r.position,
                r.item_index ?? null,
                r.fingerprint ?? null,
              ]),
            JSON.parse(JSON.stringify(r)),
            extra,
          );
        }
      }
      for (const r of (
        await client.query(
          "select u.* from public.ai_job_approval_uses u join public.ai_jobs j on j.id=u.job_id where j.organization_id=$1 and j.user_id=$2",
          [org, user],
        )
      ).rows)
        add("ai_job_approval_uses", JSON.stringify([r.job_id, r.item_key]), r);
      await client.query("commit");
      sqlite.exec("commit");
    } finally {
      await client.query("rollback").catch(() => {});
      client.release();
    }
    const rows = await backfill(
      pgDb(pool, user),
      { org, user },
      sources,
      grants,
      apply,
      verify,
    );
    const attributable = sources.filter(
      (s) =>
        s.effect &&
        !s.definition &&
        (s.source === "app_tool_executions" || s.effect.tool === "unrecorded"),
    ).length;
    console.log(
      JSON.stringify({
        mode: apply ? "apply" : verify ? "verify" : "dry-run",
        effectsRequiringIdentityReview: attributable,
        unattributedDeliveries: has("wf_events")
          ? Number(sqlite.prepare("select count(*) n from wf_events").get()?.n)
          : 0,
        counts: rows.reduce<Record<string, number>>((counts, r) => {
          counts[r.disposition] = (counts[r.disposition] ?? 0) + 1;
          return counts;
        }, {}),
      }),
    );
  } finally {
    sqlite.close();
    await pool.end();
  }
}
main().catch(() => {
  console.error(
    "Backfill failed. Check loopback snapshot, owner, migration and arguments.",
  );
  process.exitCode = 1;
});
