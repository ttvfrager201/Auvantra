import { Pool } from "pg";

async function main() {
  const url = process.env.RUNTIME_REPORT_DATABASE_URL;
  if (!url) throw new Error("Set a read-only reporting connection");
  const limit = Number(process.argv[2] ?? 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new Error("Run limit must be 1..100");
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("begin read only");
    const { rows } = await client.query(
      `with recent as (
      select org_id,id,created_at from public.rt_runs where kind='interactive' order by created_at desc limit $1)
      select r.org_id,r.id run_id,e.data->>'stage' stage,count(*)::int spans,
        round(sum((e.data->>'ms')::numeric),2) total_ms,
        round(max((e.data->>'ms')::numeric),2) max_ms
      from recent r join public.rt_events e on (e.org_id,e.run_id)=(r.org_id,r.id)
      where e.type='timing' group by r.org_id,r.id,r.created_at,e.data->>'stage'
      order by r.created_at desc, total_ms desc`,
      [limit],
    );
    console.table(rows);
    console.log(
      "Nested spans overlap; stage totals are not additive wall-clock time.",
    );
    await client.query("commit");
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
    await pool.end();
  }
}
main().catch(() => {
  console.error(
    "Runtime timings unavailable; verify read-only reporting access.",
  );
  process.exitCode = 1;
});
