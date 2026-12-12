import { Pool } from "pg";
async function main() {
  const url = process.env.RUNTIME_REPORT_DATABASE_URL;
  if (!url) throw Error("Set a read-only reporting connection");
  const pool = new Pool({ connectionString: url, max: 1 });
  const c = await pool.connect();
  try {
    await c.query("begin isolation level repeatable read read only");
    const { rows } = await c.query(
      "select public.rt_operational_report() report",
    );
    console.log(JSON.stringify(rows[0].report));
    await c.query("commit");
  } finally {
    await c.query("rollback").catch(() => {});
    c.release();
    await pool.end();
  }
}
main().catch(() => {
  console.error("Runtime report unavailable");
  process.exitCode = 1;
});
