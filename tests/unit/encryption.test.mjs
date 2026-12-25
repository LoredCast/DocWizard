// The encryption of encrypted projects (§15.1). Run with `node --test tests/unit/*.test.mjs`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

import { argon2id } from "../../web/vendor/noble/argon2.mjs";
import * as c from "../../web/app/encrypted/crypto.js";
import { carryOver, cleanPath, copyName, replacement } from "../../web/app/encrypted/text.js";
import { readZip, writeZip } from "../../web/app/encrypted/zip.js";

const kdf = async (password, salt, p) => argon2id(password, salt, { t: p.t, m: p.m, p: p.p, dkLen: 32 });
const enc = new TextEncoder();
const refused = (promise) => assert.rejects(promise, c.DecryptError);

test("Argon2id gives what the reference implementation gives", async () => {
  const key = await kdf(enc.encode("correct horse"), enc.encode("somesaltsomesalt"), { t: 3, m: 65536, p: 1 });
  assert.equal(Buffer.from(key).toString("hex"), "1109fab9f3411da6d7f3de290b062101b22d827e7ff22eb2369510f025d115de");
});

test("a vault opens with its passphrase and its recovery code, and with nothing else", async () => {
  const { vault, master, code } = await c.createVault(kdf, "eine sehr lange Passphrase", "u1");
  assert.deepEqual(await c.openVault(kdf, vault, "eine sehr lange Passphrase", "u1"), master);
  assert.deepEqual(await c.openVaultWithCode(vault, code.toLowerCase().replaceAll("-", " "), "u1"), master);
  await refused(c.openVault(kdf, vault, "eine sehr lange passphrase", "u1"));
  await refused(c.openVaultWithCode(vault, c.newRecoveryCode(), "u1"));
  await refused(c.openVault(kdf, vault, "eine sehr lange Passphrase", "u2")); // someone else's vault
  // Nothing the server gets contains the master key, the passphrase or the code.
  const sent = Buffer.from(JSON.stringify(vault));
  for (const secret of [Buffer.from(master), Buffer.from(c.toBase64(master)), "Passphrase", code, code.replaceAll("-", "")]) {
    assert.equal(sent.includes(secret), false);
  }
});

test("changing the passphrase retires the old one and the old code", async () => {
  const old = await c.createVault(kdf, "die alte Passphrase", "u1");
  const { vault, code } = await c.changePassphrase(kdf, old.master, "die neue Passphrase", "u1");
  assert.deepEqual(await c.openVault(kdf, vault, "die neue Passphrase", "u1"), old.master);
  assert.deepEqual(await c.openVaultWithCode(vault, code, "u1"), old.master);
  await refused(c.openVault(kdf, vault, "die alte Passphrase", "u1"));
  await refused(c.openVaultWithCode(vault, old.code, "u1"));
});

test("sealed data is bound to its project, file, version and author", async () => {
  const keys = new c.ProjectKeys("ep_a", c.randomBytes(32));
  const sealed = await keys.sealUpdate("ef_1", 7, "ec_x", [3, [0, "geheim"]]);
  assert.deepEqual(await keys.openUpdate("ef_1", 7, "ec_x", sealed), [3, [0, "geheim"]]);
  await refused(keys.openUpdate("ef_1", 8, "ec_x", sealed)); // reordered or replayed
  await refused(keys.openUpdate("ef_2", 7, "ec_x", sealed)); // moved to another file
  await refused(keys.openUpdate("ef_1", 7, "ec_y", sealed)); // attributed to someone else
  await refused(new c.ProjectKeys("ep_b", keys.material).openUpdate("ef_1", 7, "ec_x", sealed));
  await refused(new c.ProjectKeys("ep_a", c.randomBytes(32)).openUpdate("ef_1", 7, "ec_x", sealed));
  await refused(keys.openText("ef_1", 7, sealed)); // an update passed off as a snapshot
});

test("a changed byte anywhere is noticed", async () => {
  const keys = new c.ProjectKeys("ep_a", c.randomBytes(32));
  const sealed = await keys.sealContent("ef_1", enc.encode("a picture"));
  for (let i = 0; i < sealed.length; i++) {
    const bad = sealed.slice();
    bad[i] ^= 1;
    await refused(keys.openContent("ef_1", bad));
  }
  await refused(keys.openContent("ef_1", sealed.slice(0, -1)));
  await refused(keys.openContent("ef_1", new Uint8Array()));
});

test("sealing twice never gives the same bytes, and short texts have the same length", async () => {
  const keys = new c.ProjectKeys("ep_a", c.randomBytes(32));
  const one = await keys.sealText("ef_1", 0, "Hallo");
  const two = await keys.sealText("ef_1", 0, "Hallo");
  assert.notEqual(one, two);
  assert.equal(one.length, (await keys.sealText("ef_1", 0, "Ein etwas längerer Satz, der trotzdem kurz ist.")).length);
  assert.equal(await keys.openText("ef_1", 0, one), "Hallo");
});

test("recovery codes: no doubtful letters, and typing mistakes that look alike are read", () => {
  const codes = Array.from({ length: 50 }, c.newRecoveryCode);
  for (const code of codes) assert.match(code, /^([0-9A-HJKMNP-TV-Z]{5}-){7}[0-9A-HJKMNP-TV-Z]{5}$/);
  assert.equal(new Set(codes).size, 50);
  const code = "01A2B-3C4D5-E6F7G-8H9JK-MNPQR-STVWX-YZ012-34567";
  assert.equal(c.readRecoveryCode("oia2b 3c4d5 e6f7g 8h9jk mnpqr stvwx yzoi2 34567"), code.replaceAll("-", ""));
  assert.equal(c.readRecoveryCode("too short"), null);
});

test("unsent edits move onto the newer text, unless both touched the same passage", () => {
  const apply = (text, r) => text.slice(0, r.from) + r.insert + text.slice(r.to);
  const base = "One. Two. Three.";
  const cases = [
    ["One. Two. Three. Four.", "Zero. One. Two. Three.", "Zero. One. Two. Three. Four."],
    ["Zero. One. Two. Three.", "One. Two. 3.", "Zero. One. Two. 3."],
    ["One. Two. Three. Four.", base, "One. Two. Three. Four."],
  ];
  for (const [draft, current, want] of cases) assert.equal(apply(current, carryOver(base, draft, current)), want);
  assert.equal(carryOver(base, "One. 2. Three.", "One. Deux. Three."), null);
  assert.deepEqual(replacement("a😀b", "a😁b"), { from: 1, to: 3, insert: "😁" });
});

test("paths", () => {
  assert.equal(cleanPath(" figures / map.png "), "figures/map.png");
  for (const bad of ["", "../x", "a/../b", "a\u0000b", "C:\\x", "a".repeat(300)]) assert.equal(cleanPath(bad), null, bad);
  assert.equal(copyName("a/notes.md", new Set(["a/notes (unsent).md"]), "unsent"), "a/notes (unsent 2).md");
});

test("zip files: written ones are read back, and damage is noticed", async () => {
  const files = [{ path: "main.md", bytes: enc.encode("# Übung\n") }, { path: "figures/ä.bin", bytes: c.randomBytes(5000) }, { path: "empty.txt", bytes: new Uint8Array() }];
  const zip = new Uint8Array(await writeZip(files).arrayBuffer());
  assert.deepEqual(await readZip(zip), files);
  const python = process.env.PYTHON ?? "python3";
  const out = execFileSync(python, ["-c", "import sys,io,zipfile; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); assert z.testzip() is None; print(z.namelist())"], { input: zip, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
  assert.equal(out.toString().trim(), "['main.md', 'figures/ä.bin', 'empty.txt']");
  const deflated = execFileSync(python, ["-c", "import sys,io,zipfile; b=io.BytesIO(); z=zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED); z.writestr('a/b.md','text '*500); z.close(); sys.stdout.buffer.write(b.getvalue())"]);
  assert.deepEqual(await readZip(new Uint8Array(deflated)), [{ path: "a/b.md", bytes: enc.encode("text ".repeat(500)) }]);
  const bad = zip.slice();
  bad[40] ^= 1;
  await assert.rejects(readZip(bad), /damaged/);
});

test("keys are still made with the label from before the renaming", async () => {
  const material = new Uint8Array(32).fill(7);
  const base = await crypto.subtle.importKey("raw", material, "HKDF", false, ["deriveKey"]);
  const info = new TextEncoder().encode("docwizard/e2ee/1/recovery");
  const old = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info }, base,
    { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const iv = new Uint8Array(12);
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, old, new Uint8Array([1, 2, 3]));
  const opened = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await c.deriveKey(material, "recovery"), sealed);
  assert.deepEqual([...new Uint8Array(opened)], [1, 2, 3]);
});
