// LaTeX in the browser (ARCHITECTURE.md §6.4): TeX Live compiled to WebAssembly builds a project's
// PDF here, without the server. Messages are those of workers/render.js: {id, kit, text} where *text*
// replaces the kit's file for the open document; answers {id, pdf, diagnostics} or {id, error,
// diagnostics}.
//
// TeX sees its whole tree of 25,000 files, but the browser only knows their names and sizes: the
// contents of a file are fetched when TeX first opens it, and kept in the browser's cache, so the
// second document needs no network. A classic worker, since the engine is loaded with importScripts.
/* global importScripts, busytex, biber */

const VENDOR = new URL("../../vendor/browser-tex/", self.location.href);
const PROJECT = "/project";
const JOB = "document"; // the name of the PDF and the files next to it
const KEEP = 2 ** 26; // the engine's static data, put back before each run
const DIST = "/texlive/texmf-dist";
const FORMATS = {
  pdflatex: `${DIST}/texmf-var/web2c/pdftex/pdflatex.fmt`,
  xelatex: `${DIST}/texmf-var/web2c/xetex/xelatex.fmt`,
  lualatex: `${DIST}/texmf-var/web2c/luahbtex/luahblatex.fmt`,
};
const ENV = {
  TEXMFDIST: DIST, TEXMFVAR: `${DIST}/texmf-var`, TEXMFCACHE: `${DIST}/texmf-var`, TEXMFCNF: `${DIST}/web2c`,
  FONTCONFIG_PATH: "/texlive", FONTCONFIG_FILE: "/texlive/fonts.conf", ICU_DATA: "/texlive/",
  max_print_line: "1000", // messages on one line each, for the diagnostics
};
const MAX_RUNS = 4;
const encoder = new TextEncoder();

// -- Files of the TeX tree ----------------------------------------------------------------
const got = new Map(); // path -> bytes
const fresh = new Map(); // fetched during this build, to be kept
let byName = new Map(); // file name -> path, for fetching ahead
let store = null;

const keyOf = (path) => new URL(`/_tex${path}`, self.location.origin).href;

async function openStore(version) {
  if (!self.caches) return;
  try {
    for (const name of await caches.keys()) {
      if (name.startsWith("dwtex-") && name !== `dwtex-${version}`) await caches.delete(name);
    }
    store = await caches.open(`dwtex-${version}`);
  } catch {
    store = null; // no storage in this window: everything is fetched again next time
  }
}

async function keep() {
  const files = [...fresh];
  fresh.clear();
  if (!store) return;
  try {
    await Promise.all(files.map(([path, bytes]) => store.put(keyOf(path), new Response(bytes))));
  } catch { /* the browser has no room left */ }
}

// The engine and the list of files, from the cache first, so building works offline.
async function part(name) {
  const key = keyOf(`/${name}`);
  const kept = await store?.match(key);
  if (kept) return kept;
  const res = await fetch(new URL(name, VENDOR));
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  await store?.put(key, res.clone()).catch(() => {});
  return res;
}

function fetchNow(path) {
  const req = new XMLHttpRequest();
  req.open("GET", new URL(`tree${path}`, VENDOR), false);
  req.responseType = "arraybuffer";
  req.send();
  if (req.status !== 200) throw new Error(`${path}: HTTP ${req.status}`);
  const bytes = new Uint8Array(req.response);
  got.set(path, bytes);
  fresh.set(path, bytes);
  return bytes;
}

async function fetchAhead(paths) {
  await Promise.all([...new Set(paths)].filter((p) => p && !got.has(p)).map(async (path) => {
    try {
      const res = await fetch(new URL(`tree${path}`, VENDOR));
      if (!res.ok) return;
      const bytes = new Uint8Array(await res.arrayBuffer());
      got.set(path, bytes);
      fresh.set(path, bytes);
    } catch { /* fetched when TeX asks for it */ }
  }));
}

// -- The engine ---------------------------------------------------------------------------
async function boot() {
  const version = await fetch(new URL("VERSION", VENDOR)).then((r) => (r.ok ? r.text() : ""), () => "");
  if (version) await openStore(version.trim());
  else if (self.caches) { // offline: what was kept last time
    const name = (await caches.keys()).find((n) => n.startsWith("dwtex-"));
    if (!name) throw new Error("not available offline");
    store = await caches.open(name);
  }
  importScripts(new URL("busytex.js", VENDOR));
  const loadKept = async () => {
    if (!store) return;
    const prefix = keyOf("/texlive/");
    const keys = (await store.keys()).filter((r) => r.url.startsWith(prefix));
    await Promise.all(keys.map(async (request) => {
      const res = await store.match(request);
      if (res) got.set(decodeURIComponent(new URL(request.url).pathname.slice("/_tex".length)), new Uint8Array(await res.arrayBuffer()));
    }));
  };
  const [module, index] = await Promise.all([
    part("busytex.wasm").then((r) => r.arrayBuffer()).then((b) => WebAssembly.compile(b)),
    part("index.json").then((r) => r.json()),
    loadKept(),
  ]);
  const out = { lines: [] };
  const options = {
    thisProgram: "/bin/busytex",
    noInitialRun: true,
    print: (line) => out.lines.push(String(line)),
    printErr: (line) => out.lines.push(String(line)),
    preRun: [(m) => { Object.assign((m ?? options).ENV, ENV); }],
    instantiateWasm(imports, done) {
      WebAssembly.instantiate(module, imports).then(done);
      return {};
    },
  };
  const tex = await busytex(options);
  const { FS } = tex;
  const dirs = new Set(["", "/"]);
  const mkdir = (dir) => {
    if (dirs.has(dir)) return;
    mkdir(dir.slice(0, dir.lastIndexOf("/")));
    if (!FS.analyzePath(dir).exists) FS.mkdir(dir);
    dirs.add(dir);
  };
  for (const [folder, entries] of Object.entries(index)) {
    mkdir(`/${folder}`);
    const parent = FS.lookupPath(`/${folder}`).node;
    for (let i = 0; i < entries.length; i += 2) {
      const path = `/${folder}/${entries[i]}`;
      const node = FS.createNode(parent, entries[i], 0o100444, 0);
      // An ordinary file of the in-memory file system, whose contents arrive at the first read.
      const like = template(FS);
      node.node_ops = like.node_ops;
      node.stream_ops = like.stream_ops;
      node.usedBytes = entries[i + 1];
      Object.defineProperty(node, "contents", { configurable: true, get: () => got.get(path) ?? fetchNow(path) });
      parent.contents[entries[i]] = node;
      if (/\.(sty|cls|fd|def|ldf|clo|bst|cfg|tfm|pfb)$/.test(entries[i]) && !byName.has(entries[i])) byName.set(entries[i], path);
    }
  }
  mkdir(PROJECT);
  return { tex, FS, out, mkdir, head: tex.HEAPU8.slice(0, KEEP) };
}

let sample = null;
function template(FS) {
  if (!sample) {
    FS.writeFile("/tmp/.template", "x");
    sample = FS.lookupPath("/tmp/.template").node;
  }
  return sample;
}

let ready = null;
const engine = () => (ready ??= boot().catch((err) => { ready = null; throw err; }));

function run({ tex, out, head }, args) {
  out.lines = [];
  let code;
  try {
    code = tex.callMain(args);
  } catch (err) {
    if (err?.name !== "ExitStatus") {
      ready = null; // the engine is broken: start it anew for the next build
      throw err;
    }
    code = err.status;
  }
  tex._flush_streams?.();
  tex.HEAPU8.fill(0);
  tex.HEAPU8.set(head);
  return { code, lines: out.lines };
}

async function runBiber(FS, bibs) {
  if (typeof biber === "undefined") importScripts(new URL("biber.js", VENDOR));
  const module = await (runBiber.module ??= part("biber.wasm").then((r) => r.arrayBuffer()).then((b) => WebAssembly.compile(b)));
  const data = await (runBiber.data ??= part("biber.data").then((r) => r.arrayBuffer()));
  const lines = [];
  const m = await biber({
    noInitialRun: true,
    getPreloadedPackage: () => data.slice(0),
    locateFile: (path) => new URL(path, VENDOR).href,
    print: (line) => lines.push(String(line)),
    printErr: (line) => lines.push(String(line)),
    instantiateWasm(imports, done) {
      WebAssembly.instantiate(module, imports).then(done);
      return {};
    },
  });
  const work = "/home/web_user/biber";
  m.FS.chdir(work);
  for (const [path, bytes] of [[`${JOB}.bcf`, FS.readFile(`${PROJECT}/${JOB}.bcf`)], ...bibs]) {
    m.FS.mkdirTree?.(`${work}/${path}`.replace(/\/[^/]*$/, ""));
    m.FS.writeFile(`${work}/${path}`, bytes);
  }
  try {
    m.callMain(["/opt/perl-wasm/bin/biber", "--output-format=bbl", `--outfile=${JOB}.bbl`, "--nolog", `${JOB}.bcf`]);
  } catch (err) {
    if (err?.name !== "ExitStatus" && typeof err?.status !== "number") throw err;
  }
  if (m.FS.analyzePath(`${work}/${JOB}.bbl`).exists) FS.writeFile(`${PROJECT}/${JOB}.bbl`, m.FS.readFile(`${work}/${JOB}.bbl`));
  return lines;
}

// -- Messages of TeX, as the render worker reads them (worker/dokwizard_worker.py) ----------
function diagnosticsOf(lines) {
  const out = [];
  const seen = new Set();
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i].trim();
    let d = null;
    let m = /^(?:\.\/)?([^:\s]+\.(?:tex|sty|cls)):(\d+): (.+)$/.exec(text);
    if (m) d = { tool: "latex", severity: "error", file: m[1].split("/").pop(), line: Number(m[2]), message: m[3].trim() };
    else if (lines[i].startsWith("! ")) {
      d = { tool: "latex", severity: "error", message: lines[i].slice(2).trim() };
      for (const next of lines.slice(i + 1, i + 12)) {
        m = /^l\.(\d+)/.exec(next);
        if (m) { d.line = Number(m[1]); break; }
      }
    } else if (/^(LaTeX|Package \w+) Warning: .*(undefined|multiply defined)/.test(text)) {
      d = { tool: "latex", severity: "warning", message: text };
      m = /on input line (\d+)/.exec(text);
      if (m) d.line = Number(m[1]);
    } else if (/^(ERROR|WARN) - /.test(text)) { // biber
      d = { tool: "biber", severity: text.startsWith("ERROR") ? "error" : "warning", message: text.replace(/^\w+ - /, "") };
    }
    if (!d) continue;
    if (d.severity === "error") {
      for (const next of lines.slice(i + 1, i + 12)) {
        m = /^l\.\d+ ?(.*)$/.exec(next);
        if (m) {
          if (m[1].trim()) d.context = m[1].trim().slice(-120);
          break;
        }
      }
    }
    d.message = d.message.slice(0, 500);
    const key = `${d.line}:${d.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(d);
    }
  }
  // An empty document isn't a mistake, but there is no PDF to show for it either.
  if (!out.some((d) => d.severity === "error") && lines.some((l) => l.startsWith("No pages of output"))) {
    out.unshift({ tool: "latex", severity: "error", message: "No pages of output." });
  }
  return out.slice(0, 100);
}

// -- A build ------------------------------------------------------------------------------
function bytesOf(entry) {
  if (entry.bytes) return entry.bytes;
  if ("text" in entry) return encoder.encode(entry.text);
  const bin = atob(entry.b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let written = new Map(); // project path -> the kit's entry or the text, as last written
let project = null;

function wipe(FS, dir) {
  for (const name of FS.readdir(dir)) {
    if (name === "." || name === "..") continue;
    const path = `${dir}/${name}`;
    if (FS.isDir(FS.stat(path).mode)) {
      wipe(FS, path);
      FS.rmdir(path);
    } else FS.unlink(path);
  }
}

// Puts the project's files where TeX finds them; only what changed since the last build.
function place({ FS, mkdir }, kit, text) {
  const same = `${kit.project}:${kit.tex.root}:${kit.tex.engine}`;
  if (project !== same) {
    FS.chdir("/");
    wipe(FS, PROJECT);
    written = new Map();
    project = same;
  }
  const files = new Map(Object.entries(kit.files));
  if (typeof text === "string" && kit.doc) files.set(kit.doc, { text });
  for (const path of written.keys()) {
    if (!files.has(path)) {
      try { FS.unlink(`${PROJECT}/${path}`); } catch { /* gone already */ }
      written.delete(path);
    }
  }
  for (const [path, entry] of files) {
    const value = entry.bytes ?? entry.text ?? entry.b64;
    if (written.get(path) === value) continue;
    const target = `${PROJECT}/${path}`;
    const folder = target.slice(0, target.lastIndexOf("/"));
    if (!FS.analyzePath(folder).exists) FS.mkdirTree(folder);
    FS.writeFile(target, bytesOf(entry));
    written.set(path, value);
  }
  return files;
}

const COMMON = new URL("tex-common.json", self.location.href);
let common = null;

// The files this document will ask for, as far as its preamble tells, all at once instead of one by
// one while TeX waits.
async function ahead(files, engineName) {
  common ??= await fetch(COMMON).then((r) => (r.ok ? r.json() : {}), () => ({}));
  const names = new Set(["ls-R"]);
  const paths = [...(common.all ?? []), ...(common[engineName] ?? [])].map((p) => DIST + p);
  for (const [path, entry] of files) {
    if (!("text" in entry) || !/\.(tex|sty|cls)$/.test(path)) continue;
    for (const m of entry.text.matchAll(/\\(documentclass|usepackage|RequirePackage|LoadClass)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) {
      const ending = m[1] === "documentclass" || m[1] === "LoadClass" ? ".cls" : ".sty";
      for (const name of m[2].split(",")) names.add(name.trim() + ending);
    }
  }
  await fetchAhead([...paths, ...[...names].map((n) => byName.get(n))]);
}

const AUX = [".aux", ".toc", ".lof", ".lot", ".out", ".bbl", ".ind", ".loa", ".lol"];

async function build(kit, text) {
  const env = await engine();
  const { FS } = env;
  const files = place(env, kit, text);
  const engineName = FORMATS[kit.tex.engine] ? kit.tex.engine : "pdflatex";
  await ahead(files, engineName);
  const file = (ending) => `${PROJECT}/${JOB}${ending}`;
  const read = (path) => (FS.analyzePath(path).exists ? FS.readFile(path, { encoding: "utf8" }) : "");
  const state = () => {
    const included = [...files.keys()].filter((p) => p.endsWith(".tex")).map((p) => `${PROJECT}/${p.slice(0, -4)}.aux`);
    return [...AUX.map(file), ...included].map(read).join("\0");
  };
  const bibs = [...files].filter(([p]) => p.endsWith(".bib")).map(([p, entry]) => [p, bytesOf(entry)]);
  const flags = ["-no-shell-escape", "-interaction=nonstopmode", "-file-line-error", `-jobname=${JOB}`];
  const command = {
    pdflatex: ["pdflatex", ...flags, "--fmt", FORMATS.pdflatex],
    xelatex: ["xelatex", ...flags, "--no-pdf", "--fmt", FORMATS.xelatex],
    lualatex: ["luahblatex", ...flags, "--output-format=pdf", "--nosocket", "--fmt", FORMATS.lualatex],
  }[engineName];
  const cited = () => (read(file(".bcf")) || [file(".aux"), ...[...files.keys()].filter((p) => p.endsWith(".tex")).map((p) => `${PROJECT}/${p.slice(0, -4)}.aux`)]
    .map(read).join("").match(/^\\(citation|bibdata|bibstyle|@input).*$/gm)?.join("\n") || "") + bibs.map(([p]) => written.get(p)).join("\0");

  FS.chdir(PROJECT);
  for (const ending of [".pdf", ".xdv", ".bcf"]) if (FS.analyzePath(file(ending)).exists) FS.unlink(file(ending));
  let result;
  let extra = [];
  for (let i = 0; i < MAX_RUNS; i++) {
    const before = state();
    result = run(env, [...command, kit.tex.root]);
    const wants = cited();
    if (wants !== build.cited) {
      if (FS.analyzePath(file(".bcf")).exists) extra = await runBiber(FS, bibs);
      else if (/^\\bibdata/m.test(read(file(".aux")))) run(env, ["bibtex8", "--8bit", `${JOB}.aux`]);
      build.cited = wants;
    }
    const index = read(file(".idx"));
    if (index && index !== build.index) {
      run(env, ["makeindex", `${JOB}.idx`]);
      build.index = index;
    }
    if (state() === before) break;
  }
  if (engineName === "xelatex" && FS.analyzePath(file(".xdv")).exists) run(env, ["xdvipdfmx", "-o", `${JOB}.pdf`, `${JOB}.xdv`]);
  const diagnostics = diagnosticsOf([...result.lines, ...extra]);
  for (const d of diagnostics) {
    // Most of the packages the server has, but not all of them.
    if (/File [`'].+' not found|font .* not (found|loadable)/i.test(d.message)) d.missing = true;
  }
  const pdf = FS.analyzePath(file(".pdf")).exists ? FS.readFile(file(".pdf")).slice() : null;
  if (!pdf) {
    // Half-written helper files must not spoil the next build.
    for (const ending of AUX) if (FS.analyzePath(file(ending)).exists) FS.unlink(file(ending));
    build.cited = build.index = null;
  }
  return { pdf: pdf?.length ? pdf : null, diagnostics, log: result.lines };
}

// One build at a time; a newer request replaces one still waiting.
let busy = false;
let waiting = null;

async function pump() {
  if (busy || !waiting) return;
  busy = true;
  const { id, kit, text } = waiting;
  waiting = null;
  const started = performance.now();
  try {
    const { pdf, diagnostics, log } = await build(kit, text);
    const ms = Math.round(performance.now() - started);
    if (pdf) postMessage({ id, pdf, diagnostics, ms }, [pdf.buffer]);
    else {
      const first = diagnostics.find((d) => d.severity === "error");
      postMessage({ id, error: first?.message ?? (log.filter(Boolean).at(-1) || "TeX made no PDF"), diagnostics, ms });
    }
  } catch (err) {
    postMessage({ id, error: String(err?.message ?? err) });
  } finally {
    busy = false;
    keep();
    pump();
  }
}

self.onmessage = ({ data }) => {
  if (data.type === "warm") {
    engine().catch(() => { /* reported by the first build */ });
    return;
  }
  if (data.type === "opened") { // for the tests and for making tex-common.json
    postMessage({ id: data.id, opened: [...got.keys()] });
    return;
  }
  if (waiting) postMessage({ id: waiting.id, superseded: true });
  waiting = data;
  pump();
};
