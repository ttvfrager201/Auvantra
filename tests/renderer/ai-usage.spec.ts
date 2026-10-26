import { test, expect } from "@playwright/test";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
const script = buildSync({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {AIUsage} from './src/components/ai-usage';createRoot(document.getElementById('root')).render(<AIUsage/>);`,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  define: { "process.env.NODE_ENV": '"production"' },
}).outputFiles[0].text;
for (const width of [360, 1440])
  test(`AI Usage displays shared Gemini capacity safely at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const data = {
      backend: "redis",
      active: {
        project: "masked-project",
        model: "gemini-3.5-flash-lite",
        key: "fingerprint",
      },
      queued: 3,
      resetAt: "2026-10-27T07:00:00Z",
      day: "2026-10-26",
      projects: [
        {
          id: "masked-project",
          label: "Project •••1234",
          identity: "configured",
          keys: [{ id: "fingerprint", label: "Key 1 · •••abcdef" }],
        },
      ],
      notice: "Local estimates only",
      models: [
        {
          project: "masked-project",
          model: "gemini-3.5-flash-lite",
          limits: { rpm: 15, tpm: 250000, rpd: 500 },
          requestsToday: 123,
          remainingToday: 377,
          rpm: 12,
          tpm: 15000,
          targetRpm: 12,
          targetTpm: 200000,
          available: false,
          reason: "rate_limited",
        },
      ],
      events: [
        {
          at: Date.now(),
          project: "masked-project",
          model: "gemini-3.5-flash-lite",
          type: "rate_limit",
          reason: "rate_limited",
        },
      ],
    };
    await page.route("**/api/ai-usage", (route) =>
      route.fulfill({ json: data }),
    );
    const css = [
      "src/app/globals.css",
      "src/app/premium.css",
      "src/app/dashboard/dashboard.css",
      "src/app/dashboard/ai-usage.css",
    ]
      .map((file) => readFileSync(file, "utf8").replace(/@import[^;]+;/g, ""))
      .join("\n");
    await page.route("http://localhost:3344/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<style>${css}</style><div class="week-two"><div id="root"></div></div>`,
      }),
    );
    await page.goto("http://localhost:3344/");
    await page.addScriptTag({ content: script });
    await expect(
      page.getByRole("heading", { name: "AI Usage", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("cell", { name: "123 / 500", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Key 1 · •••abcdef", { exact: false }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await expect(page.getByRole("button", { name: "Refresh" })).toBeEnabled();
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(page.getByText("Local estimates only")).toBeVisible();
  });
