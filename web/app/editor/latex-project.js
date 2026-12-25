// What the rest of the project offers a LaTeX document (ARCHITECTURE.md §6.3): the labels, macros,
// packages and bibliography entries of its other files, and the files to include. Read from the
// server (GET …/texts, which has everyone's unsaved edits too, and …/tree) when the page opens, on
// focus, and before completing when the last look is a while ago.
import { api } from "../ui/dom.js";
import { parseLatex, plainText } from "./latex-parse.js";

const STALE = 20000;
export const IMAGE = /\.(png|jpe?g|pdf|eps|svg)$/i;

// The entries of a .bib file: { id, type, title, author, year }.
export function parseBib(text) {
  const out = [];
  const re = /@(\w+)\s*\{\s*([^\s,{}]+)\s*,/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (/^(comment|string|preamble)$/i.test(m[1])) continue;
    const next = text.indexOf("\n@", re.lastIndex);
    const body = text.slice(re.lastIndex, next < 0 ? Math.min(text.length, re.lastIndex + 8000) : next);
    const field = (name) => {
      const f = new RegExp(`(?:^|[,\\s])${name}\\s*=\\s*(?:\\{((?:[^{}]|\\{(?:[^{}]|\\{[^{}]*\\})*\\})*)\\}|"([^"]*)"|(\\w+))`, "i").exec(body);
      return f ? plainText(f[1] ?? f[2] ?? f[3] ?? "") : "";
    };
    const authors = (field("author") || field("editor")).split(/\s+and\s+/i).filter(Boolean)
      .map((a) => (a.includes(",") ? a.split(",")[0] : a.split(/\s+/).pop()).trim());
    const year = field("year") || /\d{4}/.exec(field("date"))?.[0] || "";
    const who = authors.length > 2 ? `${authors[0]} et al.` : authors.join(" & ");
    out.push({ id: m[2], type: m[1].toLowerCase(), title: field("title"), authors, year, container: field("journal") || field("booktitle"),
               label: [who, year].filter(Boolean).join(" ") || m[2] });
  }
  return out;
}

export class LatexProject {
  constructor({ projectId, docId, path, offline = false, onChange = null }) {
    this.projectId = projectId;
    this.docId = docId;
    this.path = path;
    this.offline = offline;
    this.onChange = onChange;
    this.at = 0;
    this.loading = null;
    this.files = []; // every path of the project
    this.others = []; // { path, parsed } of the other .tex files
    this.bib = new Map(); // key -> entry, from the .bib files
    this.root = null; // the file with \documentclass this one belongs to, when it's another file
    this.known = false; // whether the other files have been read, so "unknown label" means something
  }

  // Resolves when the index is recent enough.
  refresh(force = false) {
    if (this.offline || (!force && Date.now() - this.at < STALE)) return Promise.resolve();
    this.loading ??= this.load().finally(() => { this.loading = null; });
    return this.loading;
  }

  async load() {
    try {
      const [{ docs }, { tree }] = await Promise.all([
        api("GET", `/api/projects/${this.projectId}/texts`), api("GET", `/api/projects/${this.projectId}/tree`)]);
      this.files = tree.map((e) => e.path).sort();
      this.others = docs.filter((d) => d.id !== this.docId && d.kind === "latex")
        .map((d) => ({ path: d.path, parsed: parseLatex(d.text) }));
      this.bib = new Map(docs.filter((d) => /\.bib$/i.test(d.path))
        .flatMap((d) => parseBib(d.text).map((e) => [e.id, { ...e, source: d.path }])));
      const roots = this.others.filter((o) => /\.tex$/i.test(o.path) && o.parsed.hasClass)
        .sort((a, b) => (b.path === "main.tex") - (a.path === "main.tex") || a.path.split("/").length - b.path.split("/").length);
      this.root = roots[0] ?? null;
      this.known = true;
      this.at = Date.now();
      this.onChange?.();
    } catch {
      this.at = Date.now() - STALE + 5000; // try again soon
    }
  }

  images() { return this.files.filter((f) => IMAGE.test(f) && !/\.(svg)$/i.test(f)); }

  // A picture as LaTeX finds it: its path, with or without an extension, from the root's folder.
  resolveImage(path) {
    const clean = path.replace(/^\.\//, "").replace(/^"|"$/g, "");
    if (!this.known || this.files.includes(clean)) return clean;
    for (const ext of ["pdf", "png", "jpg", "jpeg"]) {
      const hit = this.files.find((f) => f === `${clean}.${ext}` || f.endsWith(`/${clean}.${ext}`));
      if (hit) return hit;
    }
    return this.files.find((f) => f.endsWith(`/${clean}`)) ?? null;
  }

  labels() { return this.others.flatMap((o) => o.parsed.labels.map((l) => ({ ...l, file: o.path }))); }
  bibitems() { return this.others.flatMap((o) => o.parsed.bibitems); }

  // Macros of every file, the document's own last, so they win.
  macros(own) {
    const out = new Map();
    for (const o of this.others) for (const [k, v] of o.parsed.macros) out.set(k, v);
    for (const [k, v] of own.macros) out.set(k, v);
    return out;
  }

  // The parse of the file holding the preamble: this document's or the root's.
  preamble(own) { return own.hasClass ? own : this.root?.parsed ?? own; }
}
