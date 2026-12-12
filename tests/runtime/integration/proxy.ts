import { createServer, request, type Server } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { existsSync } from "node:fs";
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { stream } from "../../../src/lib/runtime/alex/turns";
import type { Owner } from "../../../src/lib/runtime/alex/context";
import type { Db } from "../../../src/lib/runtime/db";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}
export async function testProxyReconnect(db: Db, o: Owner, run: string) {
  const emit = async (type: string, text?: string) =>
    (
      await db.query<{ id: string }>(
        "insert into public.rt_events(org_id,run_id,type,data) values($1,$2,'chat',$3) returning id::text",
        [o.org, run, JSON.stringify({ type, text })],
      )
    )[0].id;
  const first = await emit("delta", "one");
  const origin = createServer(async (req, res) => {
    if (req.url !== "/events") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<title>Stream fixture</title>");
      return;
    }
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    const response = stream(
      db,
      o,
      run,
      String(req.headers["last-event-id"] ?? "0"),
      new Request("http://localhost/events", {
        headers: { accept: "text/event-stream" },
        signal: controller.signal,
      }),
    );
    try {
      res.writeHead(200, Object.fromEntries(response.headers));
      res.flushHeaders();
      const reader = response.body!.getReader();
      while (!controller.signal.aborted) {
        const r = await reader.read();
        if (r.done) break;
        res.write(r.value);
      }
      res.end();
    } catch {
      res.destroy();
    }
  });
  const upstream = await listen(origin);
  const proxy = createServer((req, res) => {
    const forward = request(
      upstream + req.url,
      { headers: req.headers },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        res.flushHeaders();
        r.pipe(res);
      },
    );
    res.on("close", () => forward.destroy());
    forward.on("error", () => res.destroy());
    forward.end();
  });
  try {
    const target = await listen(proxy);
    const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
    const browser = await chromium.launch({
      executablePath:
        process.env.RUNTIME_TEST_BROWSER ??
        (existsSync(edge) ? edge : undefined),
      args: ["--disable-background-networking"],
    });
    try {
      const page = await browser.newPage();
      await page.goto(target);
      const cursor = await page.evaluate(async () => {
        const stop = new AbortController();
        const r = await fetch("/events", { signal: stop.signal });
        const reader = r.body!.getReader(),
          decoder = new TextDecoder();
        let frame = "";
        while (!frame.includes("\n\n")) {
          const next = await reader.read();
          if (next.done) throw Error("Missing initial event");
          frame += decoder.decode(next.value, { stream: true });
        }
        stop.abort();
        return frame.split("\n")[0].slice(4);
      });
      assert.equal(cursor, first);
      const second = await emit("delta", "two"),
        third = await emit("done");
      const result = await page.evaluate(
        async (id) =>
          (await fetch("/events", { headers: { "Last-Event-ID": id } })).text(),
        cursor,
      );
      assert.deepEqual(
        result
          .split("\n")
          .filter((l) => l.startsWith("id: "))
          .map((l) => l.slice(4)),
        [second, third],
      );
      assert.ok(
        (
          await db.query(
            "select first_stream_at from public.rt_runs where id=$1",
            [run],
          )
        )[0].first_stream_at,
      );
    } finally {
      await browser.close();
    }
  } finally {
    for (const server of [proxy, origin]) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
}
