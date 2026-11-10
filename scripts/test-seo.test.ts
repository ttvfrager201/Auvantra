import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
function evaluate(siteUrl = "") {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",

        "-e",
        `
    const {marketingMetadata} = require('./src/lib/seo.ts');
    const sitemap = require('./src/app/sitemap.ts').default; const robots = require('./src/app/robots.ts').default;
    console.log(JSON.stringify({metadata: marketingMetadata('/about','About Auvuntra','About the workspace'), sitemap:sitemap(), robots:robots()}));
  `,
      ],
      {
        env: { ...process.env, SITE_URL: siteUrl },
        encoding: "utf8",
        stdio: "pipe",
      },
    ),
  );
}
test("canonical metadata and discovery agree and include only public routes", () => {
  // This origin is an isolated test fixture, never a production fallback.
  const result = evaluate("https://seo-fixture.example.org");
  assert.equal(
    result.metadata.alternates.canonical,
    "https://seo-fixture.example.org/about",
  );
  assert.equal(
    result.metadata.openGraph.url,
    result.metadata.alternates.canonical,
  );
  assert.equal(result.metadata.robots.index, true);
  assert.deepEqual(
    result.sitemap.map((entry: { url: string }) => new URL(entry.url).pathname),
    [
      "/",
      "/about",
      "/features",
      "/integrations",
      "/pricing",
      "/contact",
      "/billing-policy",
    ],
  );
  assert.equal(
    result.robots.sitemap,
    "https://seo-fixture.example.org/sitemap.xml",
  );
  assert.ok(result.robots.rules.disallow.includes("/integrations/complete"));
});
test("unset override uses the owner-confirmed production domain", () => {
  const result = evaluate();
  assert.equal(result.sitemap[0].url, "https://www.auvantra.com/");
  assert.equal(
    result.metadata.alternates.canonical,
    "https://www.auvantra.com/about",
  );
  assert.equal(result.robots.sitemap, "https://www.auvantra.com/sitemap.xml");
});
test("invalid or preview origins are rejected", () => {
  for (const url of [
    "http://localhost:3000",
    "https://preview.app.github.dev",
    "https://preview.vercel.app",
    "https://seo-fixture.example.org/path",
    "https://user:pass@seo-fixture.example.org",
  ])
    assert.throws(() => evaluate(url));
});
