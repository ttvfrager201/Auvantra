import { resolve } from "node:path";
import { getComposio } from "../src/lib/composio";
import { configureJobWebhook } from "../src/lib/jobs/webhook-setup";
async function main() {
  const index = process.argv.indexOf("--url");
  const origin = index >= 0 ? process.argv[index + 1] : process.env.APP_URL;
  if (!origin)
    throw new Error(
      "Set APP_URL or pass --url https://your-public-agentos-domain.",
    );
  const result = await configureJobWebhook({
    origin,
    envFile: resolve(".env.local"),
    sdk: getComposio(),
  });
  console.log(`Composio trigger delivery configured: ${result.url}`);
  console.log(
    "The signing secret was saved to .env.local without printing it. Restart the app and workflow worker so both use the updated environment.",
  );
}
main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Webhook setup failed.",
  );
  process.exitCode = 1;
});
