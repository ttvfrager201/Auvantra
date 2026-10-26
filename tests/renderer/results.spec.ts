import { test, expect } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { UniversalToolResult } from "../../src/components/universal-tool-result";
import { MarkdownMessage } from "../../src/components/markdown-message";
import { normalizeToolResult } from "../../src/lib/tool-result";
for (const width of [360, 768, 1440])
  test(`results remain readable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const receipt = {
      tool: "APP_LIST_FILES",
      name: "List files",
      toolkit: "unknown",
      successful: true,
      at: "2026-10-25T00:00:00Z",
      preview: "{}",
      result: normalizeToolResult({
        files: [
          {
            name: "long_filename_".repeat(40) + ".pdf",
            mimeType: "application/pdf",
            webViewLink: "https://example.com/file",
          },
        ],
      }),
    };
    const cards = renderToStaticMarkup(
      createElement(UniversalToolResult, { receipt }),
    );
    const markdown = renderToStaticMarkup(
      createElement(MarkdownMessage, {
        text:
          "# Results\n\n[Document](https://example.com/file)\n\n| Name | Value |\n|---|---|\n| Example | " +
          "long".repeat(150) +
          " |",
      }),
    );
    const css = readFileSync("src/app/dashboard/chat.css", "utf8");
    await page.setContent(
      `<style>*{box-sizing:border-box}body{margin:0;background:#14111b;color:#eee}main{padding:16px;max-width:800px;margin:auto}${css}</style><main class="ac-message">${markdown}${cards}</main>`,
    );
    await expect(
      page.getByRole("link", { name: "Document", exact: true }),
    ).toHaveAttribute("href", "https://example.com/file");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await expect(page.getByText("APP_LIST_FILES", { exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByText("unknown · List files")).toHaveCount(0);
    await expect(page.locator(".result-activity")).toHaveCount(0);
  });
