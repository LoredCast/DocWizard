// Encrypted projects (§15.1) from end to end: two people in two browsers against a real server.
// Everything the browsers send and everything the server keeps is searched for the texts, names,
// passphrases, recovery codes and keys, which must appear nowhere.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import { accessible } from "./a11y.mjs";
import { startServer } from "./server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const PASSWORD = ["a", "long", "enough", "password"].join(" ");
const RENDERS = Boolean(process.env.DOKWIZARD_FONTS_DIR); // set where the browser renderer is installed

const TEX = RENDERS && existsSync(new URL("../../web/vendor/browser-tex/VERSION", import.meta.url));

let server;
let browser;
let sent = [];          // every request body, address and socket message
const secrets = new Set(); // what must never be in them

before(async () => {
  server = await startServer();
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
});
after(async () => {
  await browser?.close();
  await server?.stop();
});

async function person(username) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: server.base, acceptDownloads: true });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.base });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.problems = [];
  page.on("pageerror", (err) => page.problems.push(err.message));
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) page.problems.push(m.text()); });
  context.on("request", (req) => sent.push(Buffer.concat([Buffer.from(`${req.url()}\n${JSON.stringify(req.headers())}\n`), req.postDataBuffer() ?? Buffer.alloc(0)])));
  page.on("websocket", (ws) => ws.on("framesent", ({ payload }) => sent.push(Buffer.from(payload))));
  await page.goto("/register");
  await page.fill('input[name="username"]', username);
  if (await page.locator('input[name="email"]').count()) await page.fill('input[name="email"]', `${username}@example.org`);
  for (const input of await page.locator('form[action="/register"] input[type="password"], main input[type="password"]').all()) await input.fill(PASSWORD);
  await page.locator('main button[type="submit"]').first().click();
  await page.waitForURL(`${server.base}/`);
  return page;
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []));
}

function nowhere(list, what) {
  for (const secret of secrets) {
    for (const form of new Set([secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)])) {
      for (const [name, data] of list) assert.equal(data.includes(form), false, `${what} ${name} contains “${form}”`);
    }
  }
}
const nothingLeaked = () => {
  nowhere(sent.map((data, i) => [`#${i} (${data.toString("utf8", 0, 90).split("\n")[0]})`, data]), "request");
  nowhere(walk(server.dir).map((f) => [f, readFileSync(f)]), "server file");
};

async function setPassphrase(page, passphrase) {
  secrets.add(passphrase);
  const dialog = page.locator("dialog.vault-dialog[open]");
  await dialog.locator('input[name="one"]').fill(passphrase);
  await dialog.locator('input[name="two"]').fill(passphrase);
  await dialog.locator('button[type="submit"]').click();
  await page.waitForSelector("#recovery-code", { timeout: 30_000 });
  const code = await page.textContent("#recovery-code");
  secrets.add(code).add(code.replaceAll("-", ""));
  await page.fill('dialog[open] input[name="last"]', "wrong");
  await page.click('dialog[open] button[type="submit"]');
  assert.match(await page.textContent('dialog[open] [role="alert"]'), /last five/);
  await page.fill('dialog[open] input[name="last"]', code.slice(-5));
  await page.click('dialog[open] button[type="submit"]');
  return code;
}

async function unlock(page, passphrase) {
  await page.fill('dialog[open] input[name="secret"]', passphrase);
  await page.click('dialog[open] button[type="submit"]');
}
const text = (page) => page.evaluate(() => document.querySelector("#editor .cm-content").cmTile?.view?.state.doc.toString() ?? document.querySelector("#editor .cm-content").innerText);
const saved = (page) => page.waitForFunction(() => document.getElementById("save-state")?.textContent === "Saved");
const has = (page, needle) => page.waitForFunction((n) => document.querySelector("#editor .cm-content")?.textContent.includes(n), needle, { timeout: 15_000 });
async function type(page, words) {
  await page.click("#editor .cm-content");
  await page.keyboard.press("Control+End");
  await page.keyboard.type(words);
}

test("encrypted projects: writing, sharing, versions, recovery, conversion, and no plaintext anywhere", async () => {
  const anna = await person("anna");
  const ben = await person("ben");
  const pass = ["violett", "Kranich", "Segelboot", "7"].join(" ");

  // -- Anna makes an encrypted project ------------------------------------------------
  secrets.add("Geheimnisprojekt").add("Quittenmarmelade").add("Fliederbusch").add("zweitesKapitel");
  await anna.click('[data-open-dialog="new-project"]');
  await anna.fill('#new-project input[name="name"]', "Geheimnisprojekt Alpha");
  await anna.check('#new-project input[name="encrypt"]');
  await anna.click('#new-project button[type="submit"]');
  const code = await setPassphrase(anna, pass);
  await anna.waitForURL(/\/e\/ep_[0-9a-f]{32}\/ef_/);
  await has(anna, "Geheimnisprojekt");
  await type(anna, "Quittenmarmelade kochen. ");
  await saved(anna);
  const docUrl = anna.url();
  const projectUrl = docUrl.replace(/\/ef_.*/, "");
  await anna.reload();
  await has(anna, "Quittenmarmelade kochen."); // from the server, opened with the kept key

  if (RENDERS) {
    await anna.waitForSelector(".pdf-sheet canvas", { timeout: 90_000 });
    const download = anna.waitForEvent("download", { timeout: 60_000 });
    await anna.click("#file-actions > summary");
    await anna.click('[data-do="docx"]');
    const docx = readFileSync(await (await download).path());
    assert.equal(docx.subarray(0, 2).toString(), "PK");
  }

  // -- She invites Ben, who joins with an account and passphrase of his own ----------------
  await anna.goto(projectUrl);
  await anna.click("#members > summary");
  await anna.click('#members .add-member button[type="submit"]');
  const link = await anna.inputValue("#members input[readonly]");
  const projectKey = link.split("#")[1];
  assert.equal(projectKey.length, 43);
  secrets.add(projectKey).add(Buffer.from(projectKey, "base64url").toString("base64"));
  await accessible(anna, "encrypted project");
  await ben.goto(link);
  await ben.getByRole("button", { name: "Join" }).click();
  await setPassphrase(ben, "Maulwurf Teleskop Butterbrot");
  await ben.waitForURL(projectUrl);
  await ben.click("table.files a");
  await has(ben, "Quittenmarmelade");

  // -- Both write at the same time -----------------------------------------------------------
  await anna.goto(docUrl);
  await has(anna, "Quittenmarmelade");
  await anna.waitForFunction(() => document.getElementById("peers").textContent === "anna, ben");
  // In paragraphs of their own: at one and the same place their letters would rightly mix.
  const lines = (page) => page.locator("#editor .cm-line").count();
  const before = await lines(ben);
  await type(anna, "\n\n");
  await ben.waitForFunction((n) => document.querySelectorAll("#editor .cm-line").length >= n, before + 2);
  await ben.click("#editor .cm-content");
  for (const key of ["Control+End", "ArrowUp", "ArrowUp", "End"]) await ben.keyboard.press(key);
  await Promise.all([type(anna, "Annas Fliederbusch blueht. "), ben.keyboard.type("Bens Fliederbusch auch. ")]);
  await Promise.all([has(anna, "auch."), has(ben, "blueht."), saved(anna), saved(ben)]);
  await saved(anna);
  assert.equal(await text(anna), await text(ben));
  for (const words of ["Annas Fliederbusch blueht.", "Bens Fliederbusch auch."]) assert.ok((await text(ben)).includes(words), words);

  // -- Edits made offline arrive later -----------------------------------------------------------
  await ben.context().setOffline(true);
  await type(ben, "Offline Fliederbusch. ");
  await ben.context().setOffline(false);
  await has(anna, "Offline Fliederbusch.");

  // -- Versions: name one, change the text, go back -------------------------------------------------
  const versions = async () => { await anna.click("#file-actions > summary"); await anna.click('[data-do="versions"]'); };
  await versions();
  secrets.add("Fassung Eins");
  await anna.fill('dialog[open] input[name="label"]', "Fassung Eins");
  await anna.click('dialog[open] form button[type="submit"]');
  await anna.waitForSelector("dialog[open]", { state: "detached" });
  await type(anna, "Spaeter dazu. ");
  await has(ben, "Spaeter dazu.");
  await versions();
  await accessible(anna, "versions of an encrypted document");
  await anna.click('dialog[open] .version-list button:has-text("Fassung Eins")');
  await anna.click('dialog[open] button:has-text("Restore this version")');
  await anna.click("dialog[open] button.danger");
  await ben.waitForFunction(() => !document.querySelector("#editor .cm-content").textContent.includes("Spaeter dazu."));

  // -- Files and the .zip -------------------------------------------------------------------------------
  await anna.goto(projectUrl);
  await anna.setInputFiles('.upload-form input[type="file"]', [
    { name: "zweitesKapitel.md", mimeType: "text/markdown", buffer: Buffer.from("# Mehr\n\nQuittenmarmelade.\n") },
    { name: "foto.bin", mimeType: "application/octet-stream", buffer: Buffer.concat([Buffer.from("Quittenmarmelade"), Buffer.alloc(3000, 7)]) }]);
  await anna.waitForSelector('table.files :text("foto.bin")');
  const zip = anna.waitForEvent("download");
  await anna.click('button:has-text("Download as .zip")');
  const bytes = readFileSync(await (await zip).path());
  assert.ok(bytes.includes("zweitesKapitel.md") && bytes.includes("Annas Fliederbusch"), "the .zip has the readable files");

  // -- Locked, forgotten, recovered -------------------------------------------------------------------------
  await anna.goto("/");
  await anna.waitForSelector('#encrypted-home a:has-text("Geheimnisprojekt Alpha")');
  await anna.click("[data-vault-lock]");
  await anna.waitForSelector('#encrypted-home a:has-text("Locked project")');
  await anna.goto(projectUrl);
  await unlock(anna, "the wrong passphrase");
  await anna.waitForSelector('dialog[open] [role="alert"]:has-text("isn\'t right")', { timeout: 20_000 });
  await anna.click('dialog[open] button:has-text("Forgot the passphrase?")');
  await anna.fill('dialog[open] input[name="code"]', code.toLowerCase());
  const pass2 = "Neue Worte Leuchtturm 9";
  const code2 = await setPassphrase(anna, pass2);
  assert.notEqual(code2, code);
  await anna.waitForSelector('h1:has-text("Geheimnisprojekt Alpha")');

  // Logging out removes the key from the browser.
  await anna.goto("/");
  await anna.click(".account-menu > summary");
  await anna.click('form[action="/logout"] button');
  await anna.waitForURL(/\/login/);
  await anna.fill('input[name="username"]', "anna");
  await anna.fill('input[name="password"]', PASSWORD);
  await anna.click('main button[type="submit"]');
  await anna.waitForSelector('#encrypted-home a:has-text("Locked project")');
  await anna.click("[data-vault-unlock]");
  await unlock(anna, pass2);
  await anna.waitForSelector('#encrypted-home a:has-text("Geheimnisprojekt Alpha")', { timeout: 20_000 });

  // -- Ben is removed: his open page closes, the address no longer works ------------------------------------------
  await ben.goto(docUrl);
  await has(ben, "Quittenmarmelade");
  await anna.goto(projectUrl);
  await anna.click("#members > summary");
  await anna.click('#members li:has-text("ben") button');
  await anna.click("dialog[open] button.danger");
  await anna.waitForSelector('#members li:has-text("ben")', { state: "detached" });
  assert.equal((await ben.goto(docUrl)).status(), 404);
  nothingLeaked();

  // -- An ordinary project becomes an encrypted one ----------------------------------------------------------------------
  await anna.goto("/");
  await anna.click('[data-open-dialog="new-project"]');
  await anna.fill('#new-project input[name="name"]', "Offenes Tagebuch");
  await anna.click('#new-project button[type="submit"]');
  await anna.waitForURL(/\/p\//);
  await type(anna, "Heuschnupfen im Mai. ");
  await saved(anna);
  const plain = anna.url().replace(/(\/p\/[^/]+).*/, "$1");
  await anna.goto(plain);
  await anna.setInputFiles('.upload-form input[type="file"]', [
    { name: "notiz.md", mimeType: "text/markdown", buffer: Buffer.from("Heuschnupfen, noch einmal.\n") },
    { name: "bild.bin", mimeType: "application/octet-stream", buffer: Buffer.from("Heuschnupfen als Datei") }]);
  await anna.waitForSelector('table.files :text("notiz.md")');
  assert.ok(walk(server.dir).some((f) => readFileSync(f).includes("Heuschnupfen")), "an ordinary text can be found on the server");
  await anna.goto(`${plain}?tab=settings&open=encrypt`);
  await anna.check("[data-encrypt-sure]");
  await anna.click("[data-encrypt-go]");
  await Promise.race([anna.waitForURL(/\/e\/ep_/, { timeout: 25_000 }), anna.waitForSelector("[data-encrypt-state].error", { timeout: 25_000 })
    .then(async (node) => assert.fail(await node.textContent()), () => {})]);
  await anna.waitForSelector('h1:has-text("Offenes Tagebuch")');
  sent = [];
  await anna.click('table.files a:not(:has-text("notiz"))');
  await has(anna, "Heuschnupfen im Mai.");
  assert.equal((await anna.request.get(plain)).status(), 404);
  secrets.add("Heuschnupfen");
  nothingLeaked();

  // -- LaTeX: written as main.tex and built here, without telling the server which files the text names -------
  if (TEX) {
    await anna.goto("/");
    await anna.click('[data-open-dialog="new-project"]');
    await anna.fill('#new-project input[name="name"]', "Geheimnisprojekt Beta");
    await anna.check('#new-project input[name="format"][value="latex"]');
    await anna.check('#new-project input[name="encrypt"]');
    await anna.click('#new-project button[type="submit"]');
    await anna.waitForURL(/\/e\/ep_[0-9a-f]{32}\/ef_/);
    await anna.locator(".cm-line", { hasText: "Write here." }).click();
    await anna.keyboard.press("Home");
    await anna.keyboard.type("Quittenmarmelade \\IfFileExists{Fliederbusch.sty}{}{} ");
    await saved(anna);
    await anna.waitForFunction(() => /Quittenmarmelade/.test(document.querySelector(".pdf-viewer")?.textContent), null, { timeout: 90_000 });
    await anna.goto(anna.url().replace(/\/ef_.*/, ""));
    await anna.waitForSelector('table.files :text("references.bib")');
    assert.equal(await anna.locator('table.files :text(".md")').count(), 0);
    nothingLeaked();
  }

  assert.deepEqual([...anna.problems, ...ben.problems], []);
});
