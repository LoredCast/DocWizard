// Wide tables and formulas scroll by themselves; the page never does (filters/wide.lua). Checked in the
// HTML preview, on a published page and in a book edition, on a phone and on a desktop.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

import { startServer } from "./server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
let server;
let browser;
before(async () => {
  server = await startServer();
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
});
after(async () => {
  await browser?.close();
  await server?.stop();
});

const cells = (word) => `| ${Array.from({ length: 14 }, (_, i) => `${word}${i}`).join(" | ")} |`;
const TEXT = `---
title: Wide things
---

# First

${cells("Column")}
|${"---|".repeat(14)}
${cells("Measurement")}

: A wide table {#tbl:wide}

| A | B |
|---|---|
| 1 | 2 |

$$${Array.from({ length: 50 }, (_, i) => `\\frac{a_{${i}}}{b_{${i}}}`).join("+")}$$

Inline $${Array.from({ length: 60 }, (_, i) => `x_{${i}}`).join("+")}$ and short $a+b$.

# Second

Text.
`;

// {page: how far it scrolls sideways, inside: how many elements scroll by themselves}
const measure = (frame) => frame.evaluate(() => ({
  page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  inside: [...document.querySelectorAll(".dw-scroll")].filter((e) => e.scrollWidth > e.clientWidth + 1).length }));

test("a wide table or formula doesn't make the page scroll sideways", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: server.base });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto("/register");
  await page.fill('input[name="username"]', "wanda");
  for (const input of await page.locator('main input[type="password"]').all()) await input.fill(["a", "long", "enough", "password"].join(" "));
  await page.locator('main button[type="submit"]').first().click();
  await page.waitForURL(`${server.base}/`);
  const call = (method, path, body) => page.evaluate(async ([method, path, body]) => {
    const headers = { "Content-Type": "application/json", "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]').content };
    const r = await fetch(path, { method, headers, body: typeof body === "string" ? body : JSON.stringify(body) });
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
    return r.json();
  }, [method, path, body]);
  const project = (await call("POST", "/api/projects", { name: "Wide", starter: false })).id;
  await call("PUT", `/api/projects/${project}/assets/wide.md`, TEXT);

  await page.goto(`/p/${project}/wide.md`);
  await page.waitForSelector("#editor .cm-content");
  await page.check('input[name="preview-target"][value="html"]');
  const handle = await page.waitForSelector("iframe");
  const frame = await handle.contentFrame();
  await frame.waitForSelector(".dw-scroll");
  const preview = await measure(frame);
  assert.equal(preview.page, 0, "the preview scrolls sideways");
  assert.ok(preview.inside >= 3, `only ${preview.inside} scroll by themselves in the preview`);

  const doc = await page.evaluate(() => JSON.parse(document.getElementById("snapshot").textContent).doc.id);
  for (const edition of [false, true]) {
    const { publication } = await call("PUT", `/api/documents/${doc}/publication`, { slug: "wide-page", edition });
    for (const width of [360, 1280]) {
      const where = `${edition ? "the book edition" : "the published page"} at ${width}px`;
      const reader = await browser.newPage({ viewport: { width, height: 800 } });
      await reader.goto(publication.url);
      if (edition) await reader.locator('a:visible:has-text("First")').first().click();
      await reader.waitForSelector(".dw-scroll");
      const got = await measure(reader);
      assert.equal(got.page, 0, `${where} scrolls sideways`);
      assert.ok(got.inside >= 2, `${got.inside} scroll by themselves on ${where}`);
      const caption = await reader.locator("caption").first().boundingBox();
      assert.ok(caption.x >= 0 && caption.x + caption.width <= width, `the caption is out of sight on ${where}`);
      if (process.env.SHOTS) await reader.screenshot({ path: `${process.env.SHOTS}/wide-${edition ? "book" : "page"}-${width}.png` });
      await reader.close();
    }
  }
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/wide-preview.png` });
  await context.close();
});
