// Turning an ordinary project into an encrypted one (ARCHITECTURE.md §15.1). The original is only
// deleted after the encrypted copy was loaded back, opened, and is the same as the original at
// that moment.
import { api, el, t } from "../ui/dom.js";
import { forgetProject } from "../store/idb.js";
import { Contents, loadProject } from "./files.js";
import { isText } from "./text.js";
import { requireUnlocked } from "./unlock.js";
import { createProject } from "./vault.js";
import { readZip } from "./zip.js";

const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

async function archive(id) {
  const res = await fetch(`/api/projects/${id}/archive`, { credentials: "same-origin", cache: "no-store" });
  if (!res.ok) throw new Error(t("The request failed ({status}).", { status: res.status }));
  // The archive holds one folder, named after the project.
  return (await readZip(new Uint8Array(await res.arrayBuffer()))).map((f) => ({ ...f, path: f.path.slice(f.path.indexOf("/") + 1) }));
}

function asFile({ path, bytes }) {
  if (isText(path)) try {
    const text = decoder.decode(bytes);
    // Only what comes back byte for byte is kept as a text.
    if (!text.includes("\r") && encoder.encode(text).length === bytes.length) return { path, text };
  } catch { /* another encoding: kept as a file */ }
  return { path, bytes };
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

function differs(original, copy) {
  const have = new Map(copy.map((f) => [f.path, f.bytes ?? encoder.encode(f.text)]));
  if (have.size !== original.length) return true;
  return original.some(({ path, bytes }) => !have.has(path) || !same(bytes, have.get(path)));
}

export async function encryptProject(id, say) {
  if (!await requireUnlocked()) return;
  const info = await api("GET", `/api/projects/${id}`);
  say(t("Reading the project…"));
  const files = await archive(id);
  // The archive holds everything, or the project stays as it is.
  const packed = new Set(files.map((f) => f.path));
  const missing = info.tree.find((f) => !packed.has(f.path));
  if (missing) throw new Error(t("{name} couldn't be read, so nothing was changed.", { name: missing.path }));
  const made = await createProject({ name: info.name, layout: info.layout }, files.map(asFile),
    (i, n) => say(t("Encrypting {i} of {n}", { i, n })));
  try {
    say(t("Checking the encrypted copy…"));
    const copy = await loadProject(made.id);
    const contents = await new Contents(copy.keys).all(copy.files);
    if (differs(await archive(id), contents)) {
      throw new Error(t("The project changed while it was being encrypted. Nothing was deleted; try again when nobody is editing."));
    }
  } catch (err) {
    await api("DELETE", `/api/encrypted/${made.id}`).catch(() => { /* a leftover copy, sealed */ });
    throw err;
  }
  say(t("Deleting the readable original…"));
  await api("POST", `/api/projects/${id}/shred`, { confirm: id });
  await forgetProject(id);
  location.href = `/e/${made.id}`;
}

export function wireConvert(box) {
  const state = box.querySelector("[data-encrypt-state]");
  const go = box.querySelector("[data-encrypt-go]");
  const sure = box.querySelector("[data-encrypt-sure]");
  sure.addEventListener("change", () => { go.disabled = !sure.checked; });
  go.addEventListener("click", async () => {
    go.disabled = true;
    state.className = "muted";
    try {
      await encryptProject(box.dataset.encryptProject, (text) => { state.textContent = text; });
    } catch (err) {
      state.className = "error";
      state.textContent = err.message;
    }
    go.disabled = !sure.checked;
  });
}
