import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  timeout: 60000,
  expect: { timeout: 10000 },
  workers: 1,
  use: {
    baseURL: "http://localhost:3100",
    headless: true,
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run build && npm start -- --port 3100",
    url: "http://localhost:3100/login",
    reuseExistingServer: false,
    timeout: 120000,
    env: {
      NEXT_DIST_DIR: ".next-e2e",
      AGENTOS_DATA_DIR: ".data/e2e-" + Date.now(),
      APP_URL: "http://localhost:3100",
      ENABLE_GEMINI: "false",
    },
  },
  reporter: "list",
});
