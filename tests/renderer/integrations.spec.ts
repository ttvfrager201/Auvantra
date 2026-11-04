import { test, expect } from "@playwright/test";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";

const script = buildSync({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {Dashboard} from './src/components/dashboard';createRoot(document.getElementById('root')).render(<Dashboard section="integrations" initial={{agents:[],business:{name:'Acme Studio',services:'',hours:'',pricing:'',duration:60,timezone:'UTC'},viewer:{id:'customer-1',orgId:'org-1',name:'Jamie',email:'jamie@example.com',role:'owner'},geminiEnabled:false}}/>);`,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  loader: { ".css": "empty" },
  platform: "browser",
  format: "iife",
  define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
}).outputFiles[0].text;

for (const [width, height] of [
  [360, 740],
  [844, 390],
  [1440, 900],
]) {
  test(`integration views scroll and account controls work at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const apps = [
      "Gmail",
      "Google Calendar",
      "Slack",
      "Notion",
      "Google Drive",
      "GitHub",
      "Linear",
      "HubSpot",
      "Asana",
      "Dropbox",
      "Figma",
      "Airtable",
    ].map((name, index) => ({
      slug: `app-${index}`,
      name,
      description: `Connect ${name} to your AI employees and automate your daily work.`,
      logo: "",
      categories: [index % 2 ? "Productivity" : "Communication"],
      tools: 125,
      noAuth: false,
    }));
    let accounts = apps.map((app) => ({
      id: `connected-account-${app.slug}`,
      slug: app.slug,
      status: "ACTIVE",
    }));
    let permissions: { accountId: string; agentId: string; mode: string }[] =
      [];
    const writes: { method: string; body: Record<string, string> }[] = [];
    await page.route("**/api/integrations", (route) => {
      const request = route.request();
      if (request.method() === "GET")
        return route.fulfill({
          json: {
            apps,
            total: apps.length,
            accounts,
            connected: accounts.map((a) => a.slug),
            agents: [{ id: "employee-1", name: "Alex" }],
            permissions,
          },
        });
      const body = request.postDataJSON();
      writes.push({ method: request.method(), body });
      if (request.method() === "PATCH")
        permissions = [
          ...permissions.filter(
            (p) => p.accountId !== body.accountId || p.agentId !== body.agentId,
          ),
          body,
        ];
      if (request.method() === "DELETE")
        accounts = accounts.filter((a) => a.id !== body.accountId);
      return route.fulfill({ json: { success: true } });
    });
    const css = [
      "src/app/globals.css",
      "src/app/premium.css",
      "src/app/dashboard/dashboard.css",
      "src/app/dashboard/chat.css",
      "src/app/dashboard/integrations.css",
      "src/app/dashboard/motion.css",
    ]
      .map((file) => readFileSync(file, "utf8").replace(/@import[^;]+;/g, ""))
      .join("\n");
    await page.route("http://localhost:3344/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<style>${css}</style><div id="root"></div>`,
      }),
    );
    await page.goto("http://localhost:3344/");
    await page.addScriptTag({ content: script });
    await expect(
      page.getByRole("heading", { name: "Integrations", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Connected apps", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    const row = page.getByRole("article", {
      name: "Gmail connected account",
      exact: true,
    });
    await expect(row).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: `test-results/integrations-connected-${width}.png`,
      animations: "disabled",
    });
    await row.getByRole("button", { name: /^Manage Gmail/ }).click();
    const dialog = page.getByRole("dialog", {
      name: "Manage Gmail",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("radio", { name: "Ask before changes", exact: true }),
    ).toBeChecked();
    await expect(
      dialog.getByRole("button", { name: "Save permissions", exact: true }),
    ).toBeDisabled();
    expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
      true,
    );
    const readOnly = dialog.getByRole("radio", {
      name: "Read only",
      exact: true,
    });
    const radioBounds = await readOnly.boundingBox();
    const textBounds = await dialog
      .locator("label")
      .filter({ hasText: "Read only" })
      .locator("span")
      .boundingBox();
    expect(textBounds!.x).toBeGreaterThan(radioBounds!.x + radioBounds!.width);
    expect(
      Math.abs(
        textBounds!.y +
          textBounds!.height / 2 -
          radioBounds!.y -
          radioBounds!.height / 2,
      ),
    ).toBeLessThan(3);
    await page.screenshot({
      path: `test-results/integrations-manage-${width}.png`,
      animations: "disabled",
    });
    await dialog.getByRole("radio", { name: "Read only", exact: true }).check();
    expect(writes).toHaveLength(0);
    await dialog
      .getByRole("button", { name: "Save permissions", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    expect(writes[0]).toEqual({
      method: "PATCH",
      body: {
        accountId: "connected-account-app-0",
        agentId: "employee-1",
        mode: "read",
      },
    });
    await row.getByRole("button", { name: /^Manage Gmail/ }).click();
    await expect(
      dialog.getByRole("radio", { name: "Read only", exact: true }),
    ).toBeChecked();
    await dialog
      .getByRole("radio", {
        name: "Allow approved actions automatically",
        exact: true,
      })
      .check();
    await dialog
      .getByRole("button", { name: "Save permissions", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    expect(writes[1]).toEqual({
      method: "PATCH",
      body: {
        accountId: "connected-account-app-0",
        agentId: "employee-1",
        mode: "allow",
      },
    });
    await row.getByRole("button", { name: /^Manage Gmail/ }).click();
    await dialog
      .getByRole("button", { name: "Disconnect", exact: true })
      .click();
    await expect(
      dialog.getByText("Your AI employees will lose access to this account."),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(writes.filter((w) => w.method === "DELETE")).toHaveLength(0);
    await dialog
      .getByRole("button", { name: "Disconnect", exact: true })
      .click();
    await dialog
      .getByRole("button", { name: "Disconnect account", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toHaveCount(0);
    expect(writes[2]).toEqual({
      method: "DELETE",
      body: { accountId: "connected-account-app-0" },
    });
    const lastRow = page.getByRole("article", {
      name: "Airtable connected account",
      exact: true,
    });
    await lastRow.scrollIntoViewIfNeeded();
    await expect(
      lastRow.getByRole("button", { name: /^Manage Airtable/ }),
    ).toBeInViewport();
    await page
      .getByRole("button", { name: "Discover apps", exact: true })
      .click();
    await expect(
      page.getByRole("textbox", { name: "Search integrations", exact: true }),
    ).toBeVisible();
    if (height > 520) {
      const catalogBounds = await page
        .getByRole("region", { name: "Available integrations", exact: true })
        .boundingBox();
      expect(catalogBounds!.height).toBeGreaterThan(height * 0.55);
    }
    await expect(
      page
        .locator(".integration-card")
        .first()
        .getByRole("heading", { name: "Gmail", exact: true }),
    ).toBeInViewport();
    await page.screenshot({
      path: `test-results/integrations-discover-expanded-${width}.png`,
      animations: "disabled",
    });
    await page
      .getByRole("textbox", { name: "Search integrations", exact: true })
      .fill("Gmail");
    await expect(
      page.getByRole("button", { name: "Connect Gmail", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: `test-results/integrations-discover-${width}.png`,
      animations: "disabled",
    });
    await page
      .getByRole("button", { name: "Permissions", exact: true })
      .click();
    await expect(
      page.getByRole("region", { name: "App permissions", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Manage Google Calendar/ }),
    ).toHaveText("Edit permissions");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  });
}
