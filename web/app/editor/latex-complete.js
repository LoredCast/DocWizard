// Autocomplete for LaTeX (ARCHITECTURE.md §6.3): commands with what they do in plain words, whole
// environments, labels with their number and caption, sources of the bibliography, the project's
// files, packages and classes, and the project's own macros. Picking something that needs a package
// loads it; picking a math command outside math puts it in $…$. "/" at the start of a line lists
// what can be inserted, for people who don't know the commands.
import { snippet, startCompletion } from "codemirror";
import { t } from "../ui/dom.js";
import { fold, libraryField, scoreItem } from "./citations.js";
import { CLASSES, COMMANDS, COMMAND_BY_NAME, ENVIRONMENTS, ENV_BY_NAME, PACKAGES, hasPackage } from "./latex-data.js";
import { ensurePackages } from "./latex-commands.js";
import { CITE_CMDS, REF_CMDS, inMath, parsed } from "./latex-parse.js";
import { loadTemml, renderMath } from "./math.js";

// Numbered fields, so ones that hold a number and ones without a name work too.
export function numbered(template) {
  let n = 0;
  return template.replace(/#\{([^{}]*)\}/g, (_, name) => `#{${++n}:${name}}`);
}
const plain = (template) => template.replace(/#\{([^{}]*)\}/g, "$1");

// Set by the editor page: the project index, a note about packages of another file, the "/" menu.
const hooks = { project: null, elsewhere: null, inserts: () => [] };
export function setLatexHooks(next) { Object.assign(hooks, next); }

function insertSnippet(view, template, from, to) {
  snippet(numbered(template))(view, null, from, to);
}

// Loads the package an entry needs, then says where the insertion point went.
function withPackage(view, entry, from) {
  if (!entry.pkg || entry.suggestOnly) return 0;
  const before = view.state.doc.length;
  ensurePackages(view, [entry.pkg], { options: entry.pkgOptions, project: hooks.project, elsewhere: hooks.elsewhere });
  const grown = view.state.doc.length - before;
  return grown && parsed(view.state.doc).packageEnd <= from + grown ? grown : 0;
}

export function applyCommand(view, cmd, from, to) {
  const { state } = view;
  const p = parsed(state.doc);
  const math = inMath(p, from);
  const shift = withPackage(view, cmd, from);
  const next = state.sliceDoc(to, to + 1);
  let template = cmd.tpl;
  // Changing the command of an existing \old{…}: only the name.
  if (next === "{" && template.includes("{")) template = `\\${cmd.name}`;
  else if (cmd.list) template = template.replace(/#\{[^{}]*\}(?=\}$)/, "#{}");
  if (cmd.math && !math && from >= p.preambleEnd && !(p.hasClass && !p.preambleEnd)) template = `$${template}$`;
  // A command name runs into the letters after it.
  if (/\\[a-zA-Z]+$/.test(template) && /[a-zA-Z]/.test(next)) template += " ";
  insertSnippet(view, template, from + shift, to + shift);
  if (cmd.list) startCompletion(view);
}

export function environmentTemplate(env, { star = "" } = {}) {
  const name = env.name + star;
  const body = env.body.split("\n").map((l) => `  ${l}`).join("\n");
  return `\\begin{${name}}${env.args ?? ""}\n${body}\n\\end{${name}}`;
}

export function applyEnvironment(view, env, from, to) {
  // The } that closed the bracket by itself, and an \end{} typed before, belong to the new one.
  const rest = view.state.sliceDoc(to, to + 1);
  let end = to + (rest === "}" ? 1 : 0);
  let shift = withPackage(view, env, from);
  if (env.theorem) shift += theorem(view, env, from + shift);
  end += shift;
  insertSnippet(view, environmentTemplate(env), from + shift, end);
}

// \begin{theorem} needs a \newtheorem in the preamble.
function theorem(view, env, from) {
  const p = parsed(view.state.doc);
  if (!p.hasClass || p.theorems.has(env.name) || p.docClass === "beamer" || p.packageEnd < 0 || p.packageEnd > from) return 0;
  const before = view.state.doc.length;
  ensurePackages(view, ["amsthm"]);
  const at = view.state.doc.lineAt(parsed(view.state.doc).packageEnd).to;
  view.dispatch({ changes: { from: at, insert: `\n\\newtheorem{${env.name}}{${t(env.theorem)}}` }, userEvent: "input.package" });
  return view.state.doc.length - before;
}

const mathInfo = (template) => () => {
  const node = document.createElement("div");
  node.className = "cm-latex-info";
  loadTemml().then((temml) => { if (temml) node.replaceChildren(renderMath(plain(template), true)); });
  return node;
};

const KINDS = { figure: "Figure", table: "Table", equation: "Equation", section: "Section", theorem: "Theorem", item: "Item", listing: "Listing" };
export const labelName = (l) => [l.file ? t(KINDS[l.kind] ?? "Section") : `${t(KINDS[l.kind] ?? "Section")}${l.n ? ` ${l.n}` : ""}`, l.caption].filter(Boolean).join(": ");

// The labels of this document, then those of the other files.
export function allLabels(p) {
  const single = !p.includes.length && p.hasClass;
  return [...p.labels.map((l) => (single ? l : { ...l, n: "" })), ...(hooks.project?.labels() ?? [])];
}

// Every source that can be cited: the library's items from .bib files, then entries and \bibitems
// only the text has.
export function allSources(state) {
  const out = new Map();
  for (const item of (state.field(libraryField, false) ?? new Map()).values()) {
    if (!item.source || /\.bib$/i.test(item.source)) out.set(item.id, item);
  }
  for (const [id, e] of hooks.project?.bib ?? []) if (!out.has(id)) out.set(id, e);
  for (const b of [...parsed(state.doc).bibitems, ...(hooks.project?.bibitems() ?? [])]) {
    if (!out.has(b.id)) out.set(b.id, { id: b.id, label: b.text.slice(0, 60) || b.id, title: b.text, authors: [], year: "" });
  }
  return out;
}

function commandOptions(p, math, preamble) {
  const options = COMMANDS.map((cmd) => {
    const fits = cmd.both || Boolean(cmd.math) === math;
    let boost = (cmd.boost ?? 0) + (fits ? 20 : -30);
    // biblatex or natbib commands only first where that package is used.
    if (cmd.suggestOnly) boost += hasPackage(hooks.project?.preamble(p) ?? p, cmd.pkg) ? 20 : -20;
    return { label: `\\${cmd.name}`, detail: cmd.greek ? cmd.info : t(cmd.info), type: "keyword", boost,
             ...(cmd.math && cmd.tpl.includes("#{") ? { info: mathInfo(cmd.tpl) } : {}),
             apply: (view, _c, from, to) => applyCommand(view, cmd, from, to) };
  });
  if (!preamble) {
    for (const env of ENVIRONMENTS) {
      if (Boolean(env.math) !== math && env.math) continue;
      options.push({ label: `\\begin{${env.name}}`, detail: t(env.info), type: "type", boost: (env.boost ?? 0) + (math ? -20 : 10),
                     apply: (view, _c, from, to) => applyEnvironment(view, env, from, to) });
    }
  }
  const macros = hooks.project ? hooks.project.macros(p) : p.macros;
  for (const m of macros.values()) {
    if (COMMAND_BY_NAME.has(m.name)) continue;
    const args = Array.from({ length: m.args - (m.optional ? 1 : 0) }, (_, i) => `{#{${i + 1}}}`).join("");
    const cmd = { name: m.name, tpl: `\\${m.name}${args}`, both: true };
    options.push({ label: `\\${m.name}`, detail: t("Your command"), type: "variable", boost: 40,
                   apply: (view, _c, from, to) => applyCommand(view, cmd, from, to) });
  }
  return options;
}

// Names after \begin{, the open one after \end{.
function environmentNames(context, p, kind, typed) {
  const from = context.pos - typed.length;
  if (kind === "end") {
    const open = p.problems.filter((x) => x.code === "open-env" && x.from < from).map((x) => x.name).reverse();
    return { from, options: [...new Set(open)].map((name, i) => ({ label: name, boost: -i, apply: closeName })), validFor: /^[\w*]*$/ };
  }
  const start = context.state.doc.lineAt(context.pos).text.slice(0, from - context.state.doc.lineAt(context.pos).from).lastIndexOf("\\begin");
  const begin = context.state.doc.lineAt(context.pos).from + start;
  const known = new Set(ENVIRONMENTS.map((e) => e.name));
  const more = [...p.theorems.keys(), ...new Set(p.envs.map((e) => e.name))].filter((n) => !known.has(n))
    .map((name) => ({ name, info: p.theorems.get(name) ?? "", body: "#{}", own: true }));
  return {
    from,
    options: [...ENVIRONMENTS, ...more].map((env) => ({
      label: env.name, detail: env.own ? env.info : t(env.info), type: "type", boost: env.boost ?? 0,
      apply: (view, _c, _from, to) => applyEnvironment(view, env, begin, to),
    })),
    validFor: /^[\w*]*$/,
  };
}
// The name, and the } after it if it isn't there.
function closeName(view, c, from, to) {
  const brace = view.state.sliceDoc(to, to + 1) === "}";
  view.dispatch({ changes: { from, to, insert: c.label + (brace ? "" : "}") }, selection: { anchor: from + c.label.length + 1 }, userEvent: "input.complete" });
}

const sourceInfo = (item) => () => {
  const node = document.createElement("div");
  node.className = "cite-info";
  const head = document.createElement("strong");
  head.textContent = item.label;
  const title = document.createElement("div");
  title.textContent = [item.title, item.container].filter(Boolean).join(". ");
  node.append(head, title);
  return node;
};

async function argument(context, p, name, typed, options) {
  const { state } = context;
  // The last of several, separated by commas.
  const word = typed.slice(typed.lastIndexOf(",") + 1).trimStart();
  const from = context.pos - word.length;
  const files = async () => { await hooks.project?.refresh(); return hooks.project?.files ?? []; };
  if (REF_CMDS.has(name)) {
    await hooks.project?.refresh();
    const seen = new Set();
    const list = allLabels(p).filter((l) => !seen.has(l.id) && seen.add(l.id));
    return { from, validFor: /^[^{},]*$/, options: list.map((l, i) => ({
      label: l.id, detail: labelName(l), info: l.file || undefined, type: "text", apply: closeName,
      boost: (l.file ? -20 : 0) + (name === "eqref" && l.kind === "equation" ? 40 : 0) - Math.min(i, 9) })) };
  }
  if (CITE_CMDS.has(name)) {
    await hooks.project?.refresh();
    const query = fold(word);
    const scored = [...allSources(state).values()].map((item) => ({ item, s: scoreItem(query, { container: "", ...item }) }))
      .filter((x) => x.s >= 0).sort((a, b) => b.s - a.s || a.item.id.localeCompare(b.item.id)).slice(0, 60);
    return { from, filter: false, options: scored.map(({ item, s }) => ({
      label: item.id, detail: item.label, info: sourceInfo(item), type: "text", boost: Math.max(-99, Math.min(99, s - 60)), apply: closeName })) };
  }
  if (name === "includegraphics") {
    await files();
    return { from, validFor: /^[^{},]*$/, options: (hooks.project?.images() ?? []).map((path) => ({ label: path, type: "text", apply: closeName })) };
  }
  if (name === "input" || name === "include" || name === "subfile") {
    const list = (await files()).filter((f) => /\.tex$/i.test(f) && f !== hooks.project.path);
    return { from, validFor: /^[^{},]*$/, options: list.map((path) => ({ label: path.replace(/\.tex$/i, ""), type: "text", apply: closeName })) };
  }
  if (name === "addbibresource" || name === "bibliography") {
    const list = (await files()).filter((f) => /\.bib$/i.test(f));
    return { from, validFor: /^[^{},]*$/, options: list.map((path) => ({ label: name === "bibliography" ? path.replace(/\.bib$/i, "") : path, type: "text", apply: closeName })) };
  }
  if (name === "usepackage" || name === "RequirePackage") {
    return { from, validFor: /^[\w-]*$/, options: PACKAGES.filter(([n]) => !p.packages.has(n) || n === word)
      .map(([label, info]) => ({ label, detail: t(info), type: "text", apply: closeName })) };
  }
  if (name === "documentclass") {
    return { from, validFor: /^[\w-]*$/, options: CLASSES.map(([label, info], i) => ({ label, detail: t(info), type: "text", boost: -i, apply: closeName })) };
  }
  if (name === "label") {
    // A name from the caption or heading above, with the usual prefix.
    const hint = labelHint(p, context.pos);
    return hint && hint.startsWith(word) ? { from, options: [{ label: hint, detail: t("From the caption or heading"), apply: closeName }] } : null;
  }
  return options;
}

export const slugOf = (s) => s.replace(/ß/g, "ss").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-")
  .replace(/^-+|-+$/g, "").split("-").slice(0, 5).join("-");
export function labelHint(p, pos) {
  const env = p.envs.filter((e) => e.n !== undefined && e.from < pos && pos < e.to).pop();
  if (env) return env.caption ? `${/table/.test(env.name) ? "tab" : "fig"}:${slugOf(env.caption)}` : null;
  const h = p.headings.filter((x) => x.from < pos).pop();
  return h && pos - h.to < 60 && slugOf(h.title) ? `${h.cmd === "chapter" ? "ch" : "sec"}:${slugOf(h.title)}` : null;
}

export async function latexCompletions(context) {
  const { state, pos } = context;
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  // Not in comments.
  if (/(^|[^\\])%/.test(before)) return null;
  const p = parsed(state.doc);

  const arg = /\\([a-zA-Z]+)\*?\s*(?:\[[^\]]*\]\s*)*\{([^{}]*)$/.exec(before);
  if (arg) {
    if (arg[1] === "begin" || arg[1] === "end") return environmentNames(context, p, arg[1], arg[2]);
    if (!/\\[a-zA-Z]*$/.test(arg[2])) return argument(context, p, arg[1], arg[2], null);
  }
  const cmd = /(^|[^\\])((?:\\\\)*)(\\[a-zA-Z@]*)$/.exec(before);
  if (cmd) {
    const from = pos - cmd[3].length;
    const preamble = p.hasClass && pos < p.preambleEnd;
    return { from, options: commandOptions(p, inMath(p, from) || inMath(p, pos), preamble), validFor: /^\\[a-zA-Z@]*$/ };
  }
  const slash = /^(\s*(?:\\item\s+)?)\/([\p{L}]*)$/u.exec(before);
  if (slash && pos >= p.preambleEnd && !inMath(p, pos) && !state.readOnly) {
    const from = pos - slash[2].length - 1;
    const options = hooks.inserts().map((x, i) => ({
      label: `/${x.label}`, displayLabel: x.label, detail: x.hint, boost: -i, type: "keyword",
      apply: (view, _c, a, b) => { view.dispatch({ changes: { from: a, to: b }, userEvent: "input.complete" }); x.run(view); } }));
    return options.length ? { from, options, validFor: /^\/[\p{L}]*$/u } : null;
  }
  return null;
}

export { ENV_BY_NAME };
