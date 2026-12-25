// The encryption of encrypted projects (ARCHITECTURE.md §15.1). Nothing here talks to the server or
// touches the page, so it can be read and tested on its own (tests/unit/encryption.test.mjs).
//
//   passphrase --Argon2id--> key --opens--> master key --opens--> project key --HKDF--> one key per file
//   recovery code --HKDF--> key --opens--> the same master key
//
// Everything sealed is AES-256-GCM with a fresh random nonce and is bound to its context: which
// project, file and version it belongs to. The server can't swap, reorder or replay pieces unnoticed.

const FORMAT = 1;
const NONCE = 12;
const TAG = 16;
export const KDF = Object.freeze({ name: "argon2id", t: 3, m: 131072, p: 1 }); // 128 MiB, about a second
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export class DecryptError extends Error {}

// -- Bytes ------------------------------------------------------------------------

export function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(text) {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const toBase64Url = (bytes) => toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
export const fromBase64Url = (text) => fromBase64(text.replaceAll("-", "+").replaceAll("_", "/"));

export const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

export function newId(prefix) {
  return prefix + [...randomBytes(16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// -- Keys -------------------------------------------------------------------------

export const aesKey = (bytes) => crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);

// A key for one purpose, made from high-entropy key material. The label keeps the name from before
// 0.4.0 for good: with another one, nothing encrypted so far could be opened.
export async function deriveKey(material, purpose) {
  const base = await crypto.subtle.importKey("raw", material, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: encoder.encode(`docwizard/e2ee/1/${purpose}`) },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// -- Sealing ------------------------------------------------------------------------

// Bytes -> format, nonce, ciphertext and tag. *context* isn't stored; opening needs the same one.
export async function sealBytes(key, bytes, context) {
  const iv = randomBytes(NONCE);
  const sealed = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(context) }, key, bytes));
  const out = new Uint8Array(1 + NONCE + sealed.length);
  out[0] = FORMAT;
  out.set(iv, 1);
  out.set(sealed, 1 + NONCE);
  return out;
}

export async function openBytes(key, bytes, context) {
  if (bytes.length < 1 + NONCE + TAG || bytes[0] !== FORMAT) throw new DecryptError("unknown format");
  try {
    return new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.subarray(1, 1 + NONCE), additionalData: encoder.encode(context) },
      key, bytes.subarray(1 + NONCE)));
  } catch {
    throw new DecryptError("wrong key, or the data was changed");
  }
}

// JSON, filled up with spaces to a multiple of *block* bytes, so lengths say less about the text.
export async function seal(key, value, context, block = 64) {
  const json = encoder.encode(JSON.stringify(value));
  const padded = new Uint8Array(Math.ceil(json.length / block) * block).fill(0x20);
  padded.set(json);
  return toBase64(await sealBytes(key, padded, context));
}

export async function open(key, sealed, context) {
  let bytes;
  try {
    bytes = fromBase64(sealed);
  } catch {
    throw new DecryptError("not base64");
  }
  return JSON.parse(decoder.decode(await openBytes(key, bytes, context)));
}

// -- The account's vault ---------------------------------------------------------------

// Letters and digits that can't be mistaken for each other, 5 bits each.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 40; // 200 bits

export function newRecoveryCode() {
  const code = [...randomBytes(CODE_LENGTH)].map((b) => ALPHABET[b & 31]).join("");
  return code.match(/.{5}/g).join("-");
}

// What someone typed -> the code, or null when it can't be one.
export function readRecoveryCode(text) {
  const code = text.toUpperCase().replace(/[^0-9A-Z]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1");
  return code.length === CODE_LENGTH && [...code].every((c) => ALPHABET.includes(c)) ? code : null;
}

const recoveryKey = (code) => deriveKey(encoder.encode(readRecoveryCode(code)), "recovery");

// *kdf* is (password bytes, salt bytes, parameters) -> 32 bytes; the page runs it in a worker.
async function passphraseKey(kdf, passphrase, salt, params) {
  return aesKey(await kdf(encoder.encode(passphrase.normalize("NFKC")), salt, params));
}

async function lockMaster(kdf, master, passphrase, code, user) {
  const salt = randomBytes(16);
  return {
    v: 1, kdf: { ...KDF }, salt: toBase64(salt),
    passphrase: toBase64(await sealBytes(await passphraseKey(kdf, passphrase, salt, KDF), master, `vault/passphrase/${user}`)),
    recovery: toBase64(await sealBytes(await recoveryKey(code), master, `vault/recovery/${user}`)),
  };
}

export async function createVault(kdf, passphrase, user) {
  const master = randomBytes(32);
  const code = newRecoveryCode();
  return { master, code, vault: await lockMaster(kdf, master, passphrase, code, user) };
}

export async function openVault(kdf, vault, passphrase, user) {
  const p = vault.kdf;
  if (vault.v !== 1 || p.name !== "argon2id" || p.m > 1048576 || p.t > 10) throw new DecryptError("unknown vault");
  const key = await passphraseKey(kdf, passphrase, fromBase64(vault.salt), p);
  return openBytes(key, fromBase64(vault.passphrase), `vault/passphrase/${user}`);
}

export async function openVaultWithCode(vault, code, user) {
  if (!readRecoveryCode(code)) throw new DecryptError("not a recovery code");
  return openBytes(await recoveryKey(code), fromBase64(vault.recovery), `vault/recovery/${user}`);
}

// A new passphrase, and a new recovery code with it. The master key stays, so no project changes.
export async function changePassphrase(kdf, master, passphrase, user) {
  const code = newRecoveryCode();
  return { code, vault: await lockMaster(kdf, master, passphrase, code, user) };
}

// -- A project's keys --------------------------------------------------------------------

export const sealProjectKey = async (master, projectKey, project, user) =>
  toBase64(await sealBytes(master, projectKey, `project-key/${project}/${user}`));

export const openProjectKey = (master, sealed, project, user) =>
  openBytes(master, fromBase64(sealed), `project-key/${project}/${user}`);

// Seals and opens everything of one project.
export class ProjectKeys {
  constructor(project, material) {
    this.project = project;
    this.material = material;
    this.cache = new Map();
  }

  key(purpose) {
    if (!this.cache.has(purpose)) this.cache.set(purpose, deriveKey(this.material, `${this.project}/${purpose}`));
    return this.cache.get(purpose);
  }

  async seal(purpose, value, context, block) {
    return seal(await this.key(purpose), value, `${this.project}/${purpose}/${context}`, block);
  }

  async open(purpose, sealed, context) {
    return open(await this.key(purpose), sealed, `${this.project}/${purpose}/${context}`);
  }

  // The project's own facts: {name, layout}.
  sealMeta(meta, revision) { return this.seal("project", meta, `meta/${revision}`, 256); }
  openMeta(sealed, revision) { return this.open("project", sealed, `meta/${revision}`); }

  // A file's facts: {path}.
  sealFileMeta(file, meta, revision) { return this.seal(file, meta, `meta/${revision}`, 256); }
  openFileMeta(file, sealed, revision) { return this.open(file, sealed, `meta/${revision}`); }

  sealUpdate(file, version, clientID, changes) { return this.seal(file, changes, `op/${version}/${clientID}`); }
  openUpdate(file, version, clientID, sealed) { return this.open(file, sealed, `op/${version}/${clientID}`); }

  sealText(file, version, text) { return this.seal(file, { text }, `text/${version}`, 1024); }
  async openText(file, version, sealed) { return (await this.open(file, sealed, `text/${version}`)).text; }

  sealLabel(file, version, label) { return this.seal(file, { label }, `label/${version}`, 128); }
  async openLabel(file, version, sealed) { return (await this.open(file, sealed, `label/${version}`)).label; }

  async sealContent(file, bytes) { return sealBytes(await this.key(file), bytes, `${this.project}/${file}/content`); }
  async openContent(file, bytes) { return openBytes(await this.key(file), bytes, `${this.project}/${file}/content`); }

  sealDraft(file, draft) { return this.seal(file, draft, "draft", 1024); }
  openDraft(file, sealed) { return this.open(file, sealed, "draft"); }
}
