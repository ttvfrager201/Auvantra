import { readFileSync } from "node:fs";
import { outputContract } from "../src/lib/runtime/output-schema";

// Accept an offline export of rt_tool_catalog or Composio tools.list items.
function main() {
  const file = process.argv[2];
  if (!file)
    throw new Error("Usage: npm run runtime:catalog-check -- catalog.json");
  const source = JSON.parse(readFileSync(file, "utf8"));
  const rows = Array.isArray(source) ? source : source.items;
  if (!Array.isArray(rows))
    throw new Error("Expected a tool array or an items array");
  let anomalies = 0;
  for (const value of rows) {
    const row = value && typeof value === "object" ? value : {};
    const contract = outputContract(row.output_schema ?? row.output_parameters);
    const shape = row.output_shape ?? contract.shape;
    const anomaly =
      !(row.tool ?? row.slug) ||
      !["envelope", "data-only", "none", "unparseable"].includes(shape) ||
      shape === "none" ||
      shape === "unparseable" ||
      contract.shape === "unparseable";
    if (anomaly) anomalies++;
    console.log(
      JSON.stringify({
        toolkit: row.toolkit?.slug ?? row.toolkit,
        tool: row.tool ?? row.slug,
        version: row.version,
        shape,
        anomaly,
      }),
    );
  }
  console.log(JSON.stringify({ tools: rows.length, anomalies }));
  if (anomalies) process.exitCode = 1;
}
main();
