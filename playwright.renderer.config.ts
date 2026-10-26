import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/renderer",
  use: { headless: true },
  reporter: "list",
});
