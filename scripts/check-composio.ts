import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { Composio } from "@composio/core";

// Load environment variables
if (existsSync(".env.local")) {
  loadEnvFile(".env.local");
}

async function main() {
  console.log("🔍 Checking AgentOS Composio connection...");

  const apiKey = process.env.COMPOSIO_API_KEY?.trim();

  if (!apiKey) {
    console.error("❌ COMPOSIO_API_KEY is missing.");
    console.error("Add it to your .env.local file.");
    process.exitCode = 1;
    return;
  }

  console.log("✅ Composio API key found.");

  try {
    // Initialize Composio
    const composio = new Composio({
      apiKey,
    });

    console.log("🔄 Connecting to Composio...");

    // Verify API authentication and toolkit access
    const toolkits = await composio.toolkits.get({
      limit: 10,
    });

    console.log("✅ Composio API connection successful!");

    // Check Gmail toolkit specifically
    console.log("🔄 Checking Gmail integration...");

    const gmail = await composio.toolkits.get("gmail");

    console.log("✅ Gmail toolkit available!");

    console.log("\n🎉 AgentOS Composio setup successful!");
    console.log("You can now proceed with connecting apps.");
  } catch (error: unknown) {
    console.error("\n❌ Composio connection failed.");

    if (error instanceof Error) {
      console.error("Error:", error.message);

      if ("status" in error) {
        console.error("HTTP Status:", error.status);
      }

      if (error.cause) {
        console.error("Cause:", error.cause);
      }
    } else {
      console.error("Unknown error:", error);
    }

    console.error("\nPossible causes:");
    console.error("- Invalid Composio API key");
    console.error("- Incorrect SDK version");
    console.error("- Network or firewall issue");
    console.error("- Toolkit lookup error");

    process.exitCode = 1;
  }
}

void main();
