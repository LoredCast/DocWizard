// The unlocked vault in this browser (ARCHITECTURE.md §15.1): the master key as a CryptoKey that
// can be used but not read out, kept in IndexedDB until logging out, "Lock", or half a day without
// use. Also this browser's sealed drafts, and the newest version of each document it has seen.
import { api, t } from "../ui/dom.js";
import * as c from "./crypto.js";

const DB = "docwizard-vault"; // the old name: renaming it would lose the drafts kept here
const IDLE = 12 * 3600 * 1000;

export const userId = () => document.querySelector('meta[name="dw-user"]')?.content ?? "";

let dbPromise = null;
function db() {
  dbPromise ??= new Promise((resolve) => {
    let req;
    try { req = indexedDB.open(DB, 1); } catch { resolve(null); return; }
    req.onupgradeneeded = () => {
      req.result.createObjectStore("keys", { keyPath: "user" });
      req.result.createObjectStore("drafts", { keyPath: "file" });
      req.result.createObjectStore("seen", { keyPath: "file" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

async function run(store, mode, fn) {
  const conn = await db();
  if (!conn) return null;
  return new Promise((resolve) => {
    const tx = conn.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result ?? null);
    tx.onerror = tx.onabort = () => resolve(null);
  });
}

// -- The master key ------------------------------------------------------------------

let master = null; // for this page, also where IndexedDB is unavailable (private windows)

export async function unlocked() {
  if (master) return master;
  const row = await run("keys", "readonly", (s) => s.get(userId()));
  if (!row || row.until < Date.now()) return null;
  master = row.key;
  await keep();
  return master;
}

const keep = () => run("keys", "readwrite", (s) => s.put({ user: userId(), key: master, until: Date.now() + IDLE }));

async function adopt(bytes) {
  master = await c.aesKey(bytes);
  await keep();
}

export async function lock() {
  master = null;
  await run("keys", "readwrite", (s) => s.clear());
}

// -- Passphrase ------------------------------------------------------------------------

function kdf(password, salt, params) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../workers/kdf.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      worker.terminate();
      if (data.key) resolve(data.key);
      else reject(new Error(t("This device doesn't have enough free memory to unlock. Close other tabs and try again.")));
    };
    worker.onerror = () => { worker.terminate(); reject(new Error(t("Unlocking failed. Reload the page and try again."))); };
    worker.postMessage({ password, salt, params });
  });
}

export const loadVault = () => api("GET", "/api/vault");

export async function setup(passphrase) {
  const made = await c.createVault(kdf, passphrase, userId());
  // Before anything depends on it: both ways in really open it.
  await c.openVault(kdf, made.vault, passphrase, userId());
  await c.openVaultWithCode(made.vault, made.code, userId());
  await api("PUT", "/api/vault", { vault: made.vault, revision: 0 });
  await adopt(made.master);
  return made.code;
}

async function openWith(vault, secret, isCode) {
  try {
    return await (isCode ? c.openVaultWithCode(vault, secret, userId()) : c.openVault(kdf, vault, secret, userId()));
  } catch (err) {
    if (!(err instanceof c.DecryptError)) throw err;
    throw new Error(isCode ? t("This recovery code isn't right.") : t("This passphrase isn't right."));
  }
}

export async function unlock(vault, secret, isCode = false) {
  await adopt(await openWith(vault, secret, isCode));
}

// Returns the new recovery code; the old passphrase and code stop working.
export async function change({ vault, revision }, secret, isCode, passphrase) {
  const bytes = await openWith(vault, secret, isCode);
  const made = await c.changePassphrase(kdf, bytes, passphrase, userId());
  await api("PUT", "/api/vault", { vault: made.vault, revision });
  await adopt(bytes);
  return made.code;
}

// -- Projects -----------------------------------------------------------------------------

export async function projectKeys(project) {
  return new c.ProjectKeys(project.id, await c.openProjectKey(await unlocked(), project.key, project.id, userId()));
}

export async function sealForMe(projectId, material) {
  return c.sealProjectKey(await unlocked(), material, projectId, userId());
}

// Creates a project and returns it with its keys. *files* are {path, text} or {path, bytes}.
export async function createProject(meta, files = [], onProgress = () => {}) {
  const id = c.newId("ep_");
  const material = c.randomBytes(32);
  const keys = new c.ProjectKeys(id, material);
  await api("POST", "/api/encrypted", { id, meta: await keys.sealMeta(meta, 1), key: await sealForMe(id, material) });
  const made = [];
  for (const [i, file] of files.entries()) {
    onProgress(i + 1, files.length);
    made.push({ ...file, id: await addFile(keys, file) });
  }
  return { id, keys, files: made };
}

export async function addFile(keys, { path, text, bytes }) {
  const id = c.newId("ef_");
  const meta = await keys.sealFileMeta(id, { path }, 1);
  const url = `/api/encrypted/${keys.project}/files`;
  if (bytes) {
    await api("POST", url, { id, kind: "binary", meta });
    await api("PUT", `/api/encrypted/files/${id}/content`, await keys.sealContent(id, bytes), { raw: true });
  } else {
    await api("POST", url, { id, kind: "text", meta, data: await keys.sealText(id, 0, text) });
  }
  return id;
}

export async function readContent(keys, id) {
  const res = await fetch(`/api/encrypted/files/${id}/content`, { credentials: "same-origin" });
  if (!res.ok) throw new Error(t("The request failed ({status}).", { status: res.status }));
  return keys.openContent(id, new Uint8Array(await res.arrayBuffer()));
}

// -- Drafts and seen versions ------------------------------------------------------------------

export const getDraft = (file) => run("drafts", "readonly", (s) => s.get(file));
export const putDraft = (file, version, data) => run("drafts", "readwrite", (s) => s.put({ file, user: userId(), version, data }));
export const dropDraft = (file) => run("drafts", "readwrite", (s) => s.delete(file));

export const seenVersion = async (file) => (await run("seen", "readonly", (s) => s.get(file)))?.version ?? 0;
export const sawVersion = (file, version) => run("seen", "readwrite", (s) => s.put({ file, version }));
