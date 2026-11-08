/** Import actual accounting observations from operator-owned invoice exports.
 * Usage: node --conditions=react-server --env-file=.env.local --import tsx scripts/import-billing-costs.ts costs.json
 * Run only with a trusted service role. No amounts are inferred or invented.
 */
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
const schema = z
  .array(
    z
      .object({
        organization_id: z.uuid(),
        event_key: z.string().min(1).max(256),
        category: z.enum(["ai", "integration", "stripe", "infrastructure"]),
        provider: z.string().min(1).max(100),
        cost_usd: z.number().finite().nonnegative(),
        cost_status: z.enum(["estimated", "verified"]),
        evidence_reference: z.string().min(1).max(500),
        created_at: z.iso.datetime(),
        policy_version: z.string().min(1).max(100),
      })
      .strict(),
  )
  .max(1000);
async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("Provide a JSON cost observation file.");
  const rows = schema.parse(JSON.parse(await readFile(file, "utf8")));
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL,
    key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key)
    throw new Error("Supabase service configuration is missing.");
  const result = await createClient(url, key, {
    auth: { persistSession: false },
  })
    .from("provider_cost_events")
    .upsert(rows, {
      onConflict: "organization_id,event_key",
      ignoreDuplicates: true,
    });
  if (result.error)
    throw new Error(
      "Cost import failed. Verify schema and source observations.",
    );
  console.log(`Imported ${rows.length} cost observations idempotently.`);
}
main().catch((error) => {
  console.error(
    error instanceof z.ZodError
      ? "Cost observation validation failed."
      : error instanceof Error
        ? error.message
        : "Cost import failed.",
  );
  process.exitCode = 1;
});
