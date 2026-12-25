// Which file a LaTeX project is built from, and with which engine: the rules of the server
// (render/scheduler.py inputs_for, render/jobs.py latex_engine), for encrypted projects, whose files
// only the browser can read.
const ROOT = /^[^%\n]*\\documentclass/m;
const PROGRAM = /^\s*%\s*!\s*TEX\s+(?:TS-)?program\s*=\s*(\w+)/im;
const PACKAGES = /^[^%\n]*?\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/gm;
const ENGINES = new Set(["lualatex", "xelatex", "pdflatex"]);
const XETEX_ONLY = new Set(["xecjk", "xltxtra", "mathspec", "xunicode"]);
const UNICODE_ONLY = new Set(["fontspec", "unicode-math", "polyglossia", "luacode", "luatexja", "luatexja-fontspec", "luatextra"]);

// *files*: [{path, text}, …]; *open*: the document being edited.
export function latexRoot(files, open) {
  const isRoot = (f) => /\.tex$/i.test(f.path) && ROOT.test(f.text ?? "");
  const own = files.find((f) => f.path === open);
  if (own && isRoot(own)) return open;
  const depth = (path) => path.split("/").length;
  return files.filter(isRoot).sort((a, b) => (a.path !== "main.tex") - (b.path !== "main.tex")
    || depth(a.path) - depth(b.path) || (a.path < b.path ? -1 : 1))[0]?.path ?? null;
}

export function latexEngine(files, root) {
  const text = files.find((f) => f.path === root)?.text ?? "";
  const asked = PROGRAM.exec(text.split("\n").slice(0, 20).join("\n"))?.[1].toLowerCase();
  if (ENGINES.has(asked)) return asked;
  const used = new Set();
  for (const f of files) {
    if (!/\.(tex|sty|cls)$/i.test(f.path) || !f.text) continue;
    for (const m of f.text.matchAll(PACKAGES)) for (const name of m[1].split(",")) used.add(name.trim().toLowerCase());
  }
  if ([...XETEX_ONLY].some((p) => used.has(p))) return "xelatex";
  return [...UNICODE_ONLY].some((p) => used.has(p)) ? "lualatex" : "pdflatex";
}
