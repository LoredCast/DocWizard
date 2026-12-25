// The LaTeX editor in a browser (§6.3): starting from a template, the visual view, tables, the
// toolbar, problems with their fixes, and two people in one document. No TeX is needed, except for
// the last test, which is skipped without latexmk.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { accessible } from "./a11y.mjs";
import { startServer } from "./server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const PASSWORD = process.env.E2E_PASSWORD ?? ["a", "long", "enough", "password"].join(" ");
const DOC = (body, setup = "") => `\\documentclass{article}\n${setup}\\begin{document}\n${body}\n\n\\end{document}\n`;

describe("LaTeX documents", () => {
  let server, browser, context, page, project;
  const errors = [];

  const open = async (path, text, on = page) => {
    if (text !== null) await call("POST", `/api/projects/${project}/documents`, { path, text });
    await on.goto(`/p/${project}/${path}`);
    await on.waitForSelector(".cm-content");
    await on.waitForFunction(() => /\d/.test(document.querySelector("#word-count")?.textContent ?? ""));
  };
  const call = (method, url, body) => page.evaluate(async ([method, url, body]) => {
    const token = document.querySelector('meta[name="csrf-token"]').content;
    const res = await fetch(url, { method, headers: { "x-csrf-token": token, "content-type": "application/json" }, body: body && JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
    return res.json();
  }, [method, url, body]);
  const saved = async (path) => (await call("GET", `/api/projects/${project}/texts`)).docs.find((d) => d.path === path).text;
  // Waits until the saved text passes *check*.
  const savedAs = async (path, check, what) => {
    let text = "";
    for (let i = 0; i < 40; i++) {
      text = await saved(path);
      if (check(text)) return text;
      await page.waitForTimeout(150);
    }
    return assert.fail(`${what}: ${JSON.stringify(text)}`);
  };
  const line = (text, on = page) => on.locator(".cm-line", { hasText: text });

  before(async () => {
    server = await startServer();
    browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
    context = await browser.newContext({ viewport: { width: 1400, height: 900 }, baseURL: server.base });
    page = await context.newPage();
    page.on("pageerror", (err) => errors.push(err.message));
    await page.goto("/register");
    await page.fill('input[name="username"]', "e2e-latex");
    await page.fill('input[name="password"]', PASSWORD);
    await page.click('form[action="/register"] button[type="submit"]');
    await page.waitForURL(`${server.base}/`);
    project = (await call("POST", "/api/projects", { name: "LaTeX" })).id;
  });

  after(async () => {
    await browser?.close();
    await server?.stop();
  });

  // First, so its build doesn't wait behind the other documents'.
  const tex = spawnSync("latexmk", ["-version"]).status === 0;
  test("a mistake doesn't cost the preview", { skip: tex ? false : "needs latexmk", timeout: 60_000 }, async () => {
    await open("mistake.tex", DOC("Hello \\nonsense there."));
    await page.locator(".latex-problems").waitFor({ state: "attached" });
    await page.waitForFunction(() => /nonsense|Undefined/.test(document.querySelector("#diagnostic").textContent), null, { timeout: 50_000 });
    await page.locator(".pdf-viewer canvas").first().waitFor();
    await page.locator("#diagnostic").click();
    await page.locator(".latex-problems li", { hasText: "\\nonsense" }).waitFor();
  });

  test("an empty file starts from a template and is written like a page", async () => {
    await open("start.tex", "\n");
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Delete");
    await page.locator(".cm-latex-start-list button").first().click();
    // The title is ready to type over.
    await page.waitForFunction(() => document.activeElement.classList.contains("cm-latex-title"));
    await page.keyboard.type("Waves & 50% wind");
    await page.keyboard.press("Enter");
    await savedAs("start.tex", (s) => s.includes("\\title{Waves \\& 50\\% wind}") && s.includes("\\section{"), "the title and the template");
    await accessible(page, "LaTeX, visual view");
  });

  test("lists, formatting and headings from the keyboard and the toolbar", async () => {
    await open("write.tex", DOC("Start."));
    await line("Start.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" 5% ");
    await page.keyboard.press("Control+b");
    await page.keyboard.type("bold");
    await page.keyboard.press("Control+b");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.locator('[data-cmd="bullet"]').click();
    await page.keyboard.type("one");
    await page.keyboard.press("Enter");
    await page.keyboard.type("two");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Results");
    await page.locator('[data-cmd="heading"]').click();
    await page.locator(".dw-insert-menu button", { hasText: "Section" }).first().click();
    const text = await savedAs("write.tex", (s) => s.includes("\\section{Results}"), "the heading");
    assert.ok(text.includes("Start. 5\\% \\textbf{bold}\n"), text);
    assert.match(text, /\\begin\{itemize\}\n\s*\\item one\n\s*\\item two\n\\end\{itemize\}/);
  });

  test("a table is typed into cell by cell", async () => {
    await open("table.tex", DOC("Start."));
    await line("Start.").click();
    await page.keyboard.press("End");
    await page.locator('[data-cmd="table"]').click();
    // On a slow computer the next frame takes a while; what is typed before it must not get lost.
    const frames = (ms) => page.evaluate((wait) => {
      window.realFrame ??= window.requestAnimationFrame;
      window.requestAnimationFrame = wait ? (f) => setTimeout(() => window.realFrame.call(window, f), wait) : window.realFrame;
    }, ms);
    await frames(400);
    await page.locator('.dw-grid-cell[data-r="2"][data-c="2"]').click();
    await page.keyboard.type("Sales");
    await frames(0);
    await page.locator('.cm-latex-table td[data-r="1"][data-c="0"]').click();
    await page.keyboard.type("Pens & ink");
    await page.keyboard.press("Tab");
    await page.keyboard.type("12");
    await frames(400);
    await page.keyboard.press("Tab"); // past the last cell: a new row
    await page.keyboard.type("Rulers");
    await frames(0);
    await page.keyboard.press("Escape");
    const text = await savedAs("table.tex", (s) => /Pens \\& ink\s*&\s*12\s*\\\\\s*Rulers\s*&/.test(s), "the cells");
    assert.ok(text.includes("\\caption{Sales}") && text.includes("\\usepackage{booktabs}"), text);
    // Clicks land on the line under the pointer, also below a table.
    await line("Start.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Here.");
    await savedAs("table.tex", (s) => s.includes("Start. Here."), "typing above the table");
  });

  test("problems are explained and fixed with a click", async () => {
    await open("fix.tex", DOC("\\begin{quote}\nopen"));
    await page.locator('[data-cmd="problems"]').click();
    await page.locator(".latex-problems li").first().waitFor();
    await accessible(page, "LaTeX, problems");
    await page.locator(".latex-problems .cm-problem-card button", { hasText: "\\end{quote}" }).click();
    await savedAs("fix.tex", (s) => s.includes("\\end{quote}"), "the fix");
  });

  test("the code is one click away", async () => {
    await open("code.tex", DOC("\\section{One}\nText."));
    await page.locator('[data-cmd="raw"]').click();
    await line("\\documentclass").waitFor();
    assert.ok(await page.locator(".cm-lineNumbers").isVisible());
    await accessible(page, "LaTeX, code");
    await page.locator('[data-cmd="raw"]').click();
    await page.locator(".cm-latex-setup").waitFor();
  });

  test("two people write in one table", async () => {
    const other = await (await browser.newContext({ storageState: await context.storageState(), viewport: { width: 1400, height: 900 }, baseURL: server.base })).newPage();
    other.on("pageerror", (err) => errors.push(err.message));
    await open("both.tex", DOC("\\begin{table}\n\\caption{Waves}\n\\begin{tabular}{ll}\nA & B \\\\\nC & D\n\\end{tabular}\n\\end{table}"));
    await open("both.tex", null, other);
    await page.locator(".cm-latex-table-caption").click();
    await page.keyboard.press("End");
    await other.locator('.cm-latex-table td[data-r="1"][data-c="1"]').click();
    await other.keyboard.press("Control+a");
    await Promise.all([page.keyboard.type(" in metres", { delay: 30 }), other.keyboard.type("seven", { delay: 40 })]);
    await other.keyboard.press("Escape");
    await savedAs("both.tex", (s) => s.includes("\\caption{Waves in metres}") && /C & seven/.test(s), "both changes");
    await other.context().close();
  });

  test("it fits a phone", async () => {
    const phone = await (await browser.newContext({ storageState: await context.storageState(), viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: server.base })).newPage();
    phone.on("pageerror", (err) => errors.push(err.message));
    await open("table.tex", null, phone);
    const wide = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(wide <= 0, `${wide}px too wide`);
    await accessible(phone, "LaTeX on a phone");
    await phone.context().close();
  });

  test("no page errors", () => assert.deepEqual(errors, []));
});
