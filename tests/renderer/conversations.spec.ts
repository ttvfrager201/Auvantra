import { test, expect } from "@playwright/test";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";

const script = buildSync({
  stdin: {
    contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {AgentChat} from './src/components/agent-chat'; const agents=[{id:'agent-one',name:'Alex',role:'Supervisor',instructions:'',status:'active',toolLimit:10},{id:'agent-two',name:'Nova',role:'Booking',instructions:'',status:'active',toolLimit:10}]; createRoot(document.getElementById('root')).render(<AgentChat agents={agents} geminiEnabled={true}/>);`,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  define: { "process.env.NODE_ENV": '"production"' },
}).outputFiles[0].text;

for (const width of [320, 360, 844, 1440])
  test(`history switching and custom rename/delete dialogs work at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width,
      height: width === 844 ? 390 : width < 400 ? 640 : 900,
    });
    let saved = [
      {
        id: "chat-one",
        agent_id: "agent-one",
        title: "Drive files",
        updated_at: new Date().toISOString(),
      },
      {
        id: "chat-two",
        agent_id: "agent-two",
        title: "Appointments",
        updated_at: "2026-01-01T12:00:00Z",
      },
    ];
    saved.push(
      ...Array.from({ length: 35 }, (_, i) => ({
        id: `extra-${i}`,
        agent_id: "agent-one",
        title: `History ${i}: ${"A_long_document_title_".repeat(8)}`,
        updated_at: "2025-01-01T12:00:00Z",
      })),
    );
    const writes: { method: string; body: Record<string, string> }[] = [];
    await page.route("**/api/chat**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === "GET") {
        const id = url.searchParams.get("conversationId");
        return route.fulfill({
          json: id
            ? {
                messages: [
                  {
                    id: `message-${id}`,
                    role: "assistant",
                    content:
                      id === "chat-two"
                        ? "Your appointments are ready."
                        : "Here are your Drive files.",
                  },
                ],
              }
            : { conversations: saved },
        });
      }
      const body = request.postDataJSON();
      writes.push({ method: request.method(), body });
      if (request.method() === "PATCH")
        saved = saved.map((c) =>
          c.id === body.id ? { ...c, title: body.title } : c,
        );
      if (request.method() === "DELETE")
        saved = saved.filter((c) => c.id !== body.id);
      return route.fulfill({ json: { ok: true } });
    });
    await page.route("http://localhost:3344/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<style>*{box-sizing:border-box}body{margin:0;font-family:Arial;background:#111;color:white}.agent-chat{height:100dvh}button{font:inherit} ${["src/app/globals.css", "src/app/premium.css", "src/app/dashboard/dashboard.css", "src/app/dashboard/chat.css", "src/app/dashboard/chat-apps.css", "src/app/dashboard/integrations.css", "src/app/dashboard/motion.css"].map((path) => readFileSync(path, "utf8").replace(/@import[^;]+;/g, "")).join("\n")}</style><div class="week-two"><div id="root"></div></div>`,
      }),
    );
    await page.goto("http://localhost:3344/");
    await page.addScriptTag({ content: script });
    await expect(page.getByText("Here are your Drive files.")).toBeVisible();
    expect(
      await page
        .locator(".markdown-message")
        .evaluate((e) => getComputedStyle(e).fontSize),
    ).toBe("16px");
    await page
      .getByRole("button", { name: "Rename conversation", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Rename conversation" }),
    ).toBeVisible();
    await page
      .getByLabel("Conversation name", { exact: true })
      .fill("Project documents");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(writes[0]).toEqual({
      method: "PATCH",
      body: { id: "chat-one", title: "Project documents" },
    });
    await expect(
      page.getByRole("button", { name: "Browse conversation history" }),
    ).toContainText("Project documents");
    await page
      .getByRole("button", { name: "Delete conversation", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Delete conversation?" }),
    ).toBeVisible();
    expect(writes.filter((w) => w.method === "DELETE")).toHaveLength(0);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(writes.filter((w) => w.method === "DELETE")).toHaveLength(0);
    await page
      .getByRole("button", { name: "Browse conversation history" })
      .click();
    const dialog = page.getByRole("dialog", { name: "Chat history" });
    await dialog.screenshot({ path: `test-results/history-${width}.png` });
    const searchInput = await page
      .getByRole("textbox", { name: "Search conversations" })
      .boundingBox();
    const searchIcon = await page
      .locator(".ac-history-search > svg")
      .boundingBox();
    expect(
      Math.abs(
        searchInput!.y +
          searchInput!.height / 2 -
          searchIcon!.y -
          searchIcon!.height / 2,
      ),
    ).toBeLessThan(3);
    const bounds = await dialog.boundingBox();
    const viewport = page.viewportSize()!;
    expect(bounds!.x).toBeGreaterThanOrEqual(8);
    expect(bounds!.y).toBeGreaterThanOrEqual(8);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width - 8);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height - 8);
    const list = page.locator(".ac-history-list");
    expect(
      await list.evaluate(
        (element) => element.scrollHeight > element.clientHeight,
      ),
    ).toBe(true);
    await list.evaluate(
      (element) => (element.scrollTop = element.scrollHeight),
    );
    await expect(
      page.getByRole("button", { name: /History 34:.*Alex/ }),
    ).toBeInViewport();
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await page
      .getByRole("textbox", { name: "Search conversations" })
      .fill("Appointments");
    await expect(
      page.getByRole("button", { name: /Appointments.*Nova/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Project documents.*Alex/ }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: /Appointments.*Nova/ }).click();
    await expect(page.getByText("Your appointments are ready.")).toBeVisible();
    await expect(page.getByLabel("Chat with agent")).toHaveValue("agent-two");
    await page
      .getByRole("button", { name: "Delete conversation", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Delete conversation", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(writes.filter((w) => w.method === "DELETE")).toEqual([
      { method: "DELETE", body: { id: "chat-two" } },
    ]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await page
      .getByRole("button", { name: "Browse conversation history" })
      .click();
    await page.getByRole("textbox", { name: "Search conversations" }).fill("");
    await expect(
      page.getByRole("button", { name: /Appointments.*Nova/ }),
    ).toHaveCount(0);
    await page.getByLabel("Filter history by agent").selectOption("agent-one");
    await expect(
      page.getByRole("button", { name: /Project documents.*Alex/ }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
