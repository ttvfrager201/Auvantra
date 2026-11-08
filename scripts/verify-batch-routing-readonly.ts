/** Metadata only: no connected-account selection, app execution, job creation or writes. */
import { getComposio } from "../src/lib/composio";
import { needsToolApproval } from "../src/lib/tool-risk";
import { discoverBatchCapability } from "../src/lib/batch/capabilities";
async function main() {
  if (!process.argv.includes("--catalog-read"))
    throw new Error(
      "Pass --catalog-read for an authenticated metadata-only probe.",
    );
  const tools = await getComposio().tools.getRawComposioTools(
    { toolkits: ["monday"], limit: 100 },
    undefined,
    { signal: AbortSignal.timeout(15000) },
  );
  const scoped = tools.filter((tool) => tool.toolkit?.slug === "monday");
  const read = scoped.find(
    (tool) =>
      !needsToolApproval(tool.slug) &&
      /^(?:MONDAY)_(?:GET|LIST|FETCH)_BOARDS$/.test(tool.slug),
  );
  const batch = scoped.filter((tool) =>
    /batch|bulk|multiple/i.test(`${tool.slug} ${tool.description || ""}`),
  );
  console.log(
    JSON.stringify({
      status: "PASS",
      probe: "authenticated Composio metadata routing",
      toolkit: "monday",
      catalogTools: scoped.length,
      readOnlyCandidate: read
        ? {
            tool: read.slug,
            version: read.version,
            hasInputSchema: !!read.inputParameters,
          }
        : null,
      batchCandidates: batch
        .map((tool) => ({
          tool: tool.slug,
          capability: discoverBatchCapability(tool),
        }))
        .slice(0, 10),
      connectedProviderExecution:
        "NOT RUN: explicit authorized test organization/user/employee IDs are not configured",
      externalAppReads: 0,
      externalAppWrites: 0,
    }),
  );
}
main().catch((error) => {
  console.error(
    JSON.stringify({
      status: "FAILED",
      probe: "metadata only",
      errorType: error instanceof Error ? error.name : "UnknownError",
      statusCode: (error as { status?: number })?.status,
      externalAppWrites: 0,
    }),
  );
  process.exitCode = 1;
});
