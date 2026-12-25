// The files of an encrypted project, opened (ARCHITECTURE.md §15.1), and what is made from them in
// the browser: PDF, Word and .zip.
import { api, t } from "../ui/dom.js";
import { buildText } from "./session.js";
import { writeZip } from "./zip.js";
import { projectKeys, readContent } from "./vault.js";

export async function loadProject(id) {
  const data = await api("GET", `/api/encrypted/${id}`);
  const keys = await projectKeys(data);
  const meta = await keys.openMeta(data.meta, data.metaRevision);
  const files = await Promise.all(data.files.map(async (f) => {
    try {
      return { ...f, path: (await keys.openFileMeta(f.id, f.meta, f.metaRevision)).path };
    } catch {
      return { ...f, path: t("(unreadable name)"), broken: true };
    }
  }));
  files.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  return { ...data, keys, name: meta.name, layout: meta.layout, files: files.filter((f) => !f.deleted), trash: files.filter((f) => f.deleted) };
}

export async function readText(keys, id) {
  return (await buildText(keys, id, await api("GET", `/api/encrypted/files/${id}`))).doc.toString();
}

// Every file's content, decrypted; unchanged ones are kept for the next preview.
export class Contents {
  constructor(keys) {
    this.keys = keys;
    this.cache = new Map();
  }

  async all(files) {
    return Promise.all(files.filter((f) => !f.broken).map(async (f) => {
      const stamp = f.kind === "text" ? f.version : f.updatedAt;
      let kept = this.cache.get(f.id);
      if (!kept || kept.stamp !== stamp) {
        kept = { stamp, data: f.kind === "text" ? { text: await readText(this.keys, f.id) } : { bytes: await readContent(this.keys, f.id) } };
        this.cache.set(f.id, kept);
      }
      return { path: f.path, ...kept.data };
    }));
  }
}

const kits = new Map();
async function kitFor(layout, target) {
  const key = `${layout}/${target}`;
  if (!kits.has(key)) kits.set(key, api("GET", `/api/encrypted/kit?layout=${encodeURIComponent(layout ?? "")}&target=${target}`));
  try {
    return await kits.get(key);
  } catch (err) {
    kits.delete(key);
    throw err;
  }
}

// Runs pandoc and Typst in a worker. The texts go to that worker and nowhere else.
export class Renderer {
  constructor() {
    this.pending = new Map();
    this.next = 0;
  }

  start() {
    this.worker = new Worker(new URL("../workers/render.js", import.meta.url), { type: "module" });
    this.worker.onmessage = ({ data }) => {
      const p = this.pending.get(data.id);
      this.pending.delete(data.id);
      if (data.superseded) p?.resolve(null);
      else if (data.error) p?.reject(new Error(data.error));
      else p?.resolve(data.pdf);
    };
    this.worker.onerror = (event) => {
      for (const p of this.pending.values()) p.reject(new Error(event.message || "render worker failed"));
      this.pending.clear();
      this.worker = null;
    };
  }

  // The PDF or Word file of the document at *path*; null when a newer request replaced this one.
  async render({ layout, target = "pdf-typst", path, files }) {
    const kit = await kitFor(layout, target);
    if (!this.worker) this.start();
    const own = Object.fromEntries(files.map(({ path: p, text, bytes }) => [`src/${p}`, bytes ? { bytes } : { text }]));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, kit: { ...kit, doc: null, files: { ...kit.files, ...own },
        pandoc: { ...kit.pandoc, "input-files": [`src/${path}`] } } });
    });
  }
}

export function save(data, name, type = "application/octet-stream") {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function saveZip(project) {
  const all = await new Contents(project.keys).all(project.files);
  const encoder = new TextEncoder();
  save(writeZip(all.map(({ path, text, bytes }) => ({ path, bytes: bytes ?? encoder.encode(text) }))), `${project.name.replace(/[\\/:*?"<>|]+/g, "-")}.zip`);
}
