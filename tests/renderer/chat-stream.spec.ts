import { test, expect } from "@playwright/test";
import { buildSync } from "esbuild";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
const script = buildSync({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {AgentChat} from './src/components/agent-chat';createRoot(document.getElementById('root')).render(<AgentChat geminiEnabled={true} agents={[{id:'123e4567-e89b-42d3-a456-426614174000',name:'Alex',role:'Supervisor',instructions:'',status:'active',toolLimit:10}]}/>);`,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  define: { "process.env.NODE_ENV": '"production"' },
}).outputFiles[0].text;
const css = [
  "src/app/globals.css",
  "src/app/premium.css",
  "src/app/dashboard/dashboard.css",
  "src/app/dashboard/chat.css",
]
  .map((file) => readFileSync(file, "utf8").replace(/@import[^;]+;/g, ""))
  .join("\n");
for (const partial of [false, true])
  test(`Stop releases the turn before sending again (${partial ? "partial reply" : "before first token"})`, async ({
    page,
  }) => {
    let active = false;
    let sends = 0;
    let releaseStop!: () => void;
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    let stopSeen!: () => void;
    const stopped = new Promise<void>((resolve) => {
      stopSeen = resolve;
    });
    let historyLoads = 0;
    const server = createServer(async (req, res) => {
      if (req.url === "/") {
        res.setHeader("Content-Type", "text/html");
        res.end(
          `<style>${css}.agent-chat{height:100dvh}</style><div class="week-two"><div id="root"></div></div>`,
        );
        return;
      }
      if (req.url === "/api/chat" && req.method === "GET") {
        if (++historyLoads > 1) return; // A history refresh must not hold the send button hostage.
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ conversations: [] }));
        return;
      }
      if (req.url === "/api/chat/stop") {
        stopSeen();
        await stopGate;
        active = false;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ stopped: true }));
        return;
      }
      if (req.url === "/api/chat" && req.method === "POST") {
        sends++;
        if (active) {
          res.statusCode = 409;
          res.end(
            JSON.stringify({
              error:
                "A response is already in progress. Please wait before retrying.",
            }),
          );
          return;
        }
        active = true;
        res.setHeader("Content-Type", "application/x-ndjson");
        res.write(
          JSON.stringify({ type: "activity", text: "Connecting to AI" }) + "\n",
        );
        if (sends === 1) {
          if (partial)
            res.write(
              JSON.stringify({
                type: "delta",
                text: "The first partial reply.",
              }) + "\n",
            );
        } else {
          active = false;
          res.write(
            JSON.stringify({
              type: "delta",
              text: "Your second reply is ready.",
            }) + "\n",
          );
          res.write(JSON.stringify({ type: "done" }) + "\n");
          // Deliberately leave this stream open: done must be enough to finish the reply.
        }
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address() as { port: number };
    try {
      await page.goto(`http://127.0.0.1:${address.port}/`);
      await page.addScriptTag({ content: script });
      const input = page.getByRole("textbox", {
        name: "Message your agent",
        exact: true,
      });
      await input.fill("First request");
      await page
        .getByRole("button", { name: "Send message", exact: true })
        .click();
      if (partial)
        await expect(
          page.getByText("The first partial reply.", { exact: true }),
        ).toBeVisible();
      else
        await expect(page.getByRole("status")).toContainText(
          "Connecting to AI",
        );
      await page
        .getByRole("button", { name: "Stop response", exact: true })
        .click();
      await stopped;
      await input.fill("Second request");
      await input.press("Enter");
      expect(sends).toBe(1);
      releaseStop();
      await expect(
        page.getByRole("button", { name: "Send message", exact: true }),
      ).toBeEnabled();
      await page
        .getByRole("button", { name: "Send message", exact: true })
        .click();
      await expect(
        page.getByText("Your second reply is ready.", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Stop response", exact: true }),
      ).toHaveCount(0);
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expect(
        page.getByText("Response stopped.", { exact: !partial }),
      ).toBeVisible();
      expect(sends).toBe(2);
      await input.fill("Third request");
      await expect(
        page.getByRole("button", { name: "Send message", exact: true }),
      ).toBeEnabled();
    } finally {
      releaseStop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
