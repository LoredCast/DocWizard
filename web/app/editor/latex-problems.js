// What is wrong in a LaTeX document, in plain words (ARCHITECTURE.md §6.3): mistakes seen while typing
// (an open brace, a missing \end, an unknown label) and the errors of the last build, each explained,
// underlined at its place, marked in the gutter, and with a fix to click where there is one.
import { Decoration, EditorView, GutterMarker, RangeSet, StateEffect, StateField, gutter, hoverTooltip } from "codemirror";
import { el, t } from "../ui/dom.js";
import { bibliographyChange, ensurePackages } from "./latex-commands.js";
import { allLabels, allSources } from "./latex-complete.js";
import { COMMANDS, ENVIRONMENTS, hasPackage, packageFor } from "./latex-data.js";
import { parsed } from "./latex-parse.js";

const setProblems = StateEffect.define();

// How many letters two names differ by, up to 2; 3 means more.
function distance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i), before = null;
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (before && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    before = prev;
    prev = row;
  }
  return prev[b.length];
}
export function closest(name, names) {
  if (name.length < 3) return null;
  let best = null, least = Math.min(2, Math.floor(name.length / 3)) + 1;
  for (const n of names) {
    const d = distance(name, n);
    if (d > 0 && d < least) { best = n; least = d; }
  }
  return best;
}
const COMMAND_NAMES = [...COMMANDS.map((c) => c.name), "begin", "end"];
const ENV_NAMES = ENVIRONMENTS.map((e) => e.name);

// The fix that loads a package, named by what it does.
const loadPackage = (name) => ({ label: t("Load the package {name}", { name }), packages: [name] });
const replaceName = (from, to) => ({ label: t("Change to {name}", { name: to }), replace: [from, to] });

// A message of TeX as { title, help, fixes }. *context* is the line up to where TeX stopped.
export function explain(message, context = "") {
  const m = (re) => re.exec(message);
  const out = (title, help = "", fixes = []) => ({ title, help, fixes });
  let x;
  if (/Undefined control sequence/.test(message)) {
    const name = /\\([a-zA-Z@]+)\s*$/.exec(context)?.[1];
    if (!name) return out(t("LaTeX doesn't know a command on this line"), t("Check its spelling, or load the package it comes from."));
    const pkg = packageFor(name);
    if (pkg) return out(t("\\{name} needs a package", { name }), t("The command comes from the package {pkg}, which this document doesn't load.", { pkg }), [loadPackage(pkg)]);
    const near = closest(name, COMMAND_NAMES);
    return near ? out(t("LaTeX doesn't know \\{name}", { name }), t("Did you mean \\{near}?", { near }), [replaceName(`\\${name}`, `\\${near}`)])
      : out(t("LaTeX doesn't know \\{name}", { name }), t("Check its spelling, or load the package it comes from."));
  }
  if ((x = m(/Environment (\S+) undefined/))) {
    const name = x[1];
    const pkg = packageFor(name);
    if (pkg) return out(t("{name} needs a package", { name }), t("It comes from the package {pkg}, which this document doesn't load.", { pkg }), [loadPackage(pkg)]);
    const near = closest(name, ENV_NAMES);
    return out(t("LaTeX doesn't know the environment {name}", { name }), near ? t("Did you mean {near}?", { near }) : t("Check its spelling, or define it in the setup."), near ? [replaceName(`{${name}}`, `{${near}}`)] : []);
  }
  if (/Missing \$ inserted/.test(message)) {
    const sign = /([_^])[^_^]*$/.exec(context)?.[1];
    return out(t("Something here only works in math"), sign === "_" ? t("The sign _ lowers text in math. For the character itself write \\_, or put the formula between $ signs.") : t("Put the formula between $ signs. For the characters _ and ^ themselves write \\_ and \\^{}."));
  }
  if ((x = m(/\\begin\{(.+?)\}.*ended by \\end\{(.+?)\}/))) return out(t("\\begin{{a}} is closed by \\end{{b}}", { a: x[1], b: x[2] }), t("Every \\begin needs an \\end with the same name."));
  if (/Extra \}|Too many \}'s|Extra \\endgroup/.test(message)) return out(t("A } too many"), t("Remove it, or add the { it belongs to."));
  if ((x = m(/(?:Paragraph ended before|File ended while scanning use of) \\?(\S+?)\s/)) || /Runaway argument/.test(message)) return out(x ? t("The { after \\{name} isn't closed", { name: x[1] }) : t("A { isn't closed"), t("Add the missing } where the argument ends."));
  if (/Missing [{}] inserted/.test(message)) return out(t("A { or } is missing"), t("Count the braces on this line: each { needs its }."));
  if ((x = m(/File [`'](.+?)' not found/)) || (x = m(/Unable to load picture or PDF file '(.+?)'/))) {
    const name = x[1];
    return /\.(sty|cls)$/.test(name) ? out(t("The package {name} isn't installed on this server", { name: name.replace(/\.\w+$/, "") }), t("Check its spelling, or upload the file to the project."))
      : out(t("The file {name} isn't in the project", { name }), t("Upload it, or correct its name. Names are case-sensitive."));
  }
  if (/Misplaced alignment tab|Extra alignment tab/.test(message)) return /Extra/.test(message) ? out(t("This table row has too many cells"), t("There are more & signs than columns. Add a column to the table, or remove an &."))
    : out(t("An & outside a table"), t("In tables, & separates the cells. For the sign itself write \\&."), [{ label: t("Write \\&"), escape: "&" }]);
  if (/macro parameter character/.test(message)) return out(t("A # in the text"), t("LaTeX uses # in definitions. For the sign itself write \\#."), [{ label: t("Write \\#"), escape: "#" }]);
  if (/missing \\item/.test(message)) return out(t("Text in a list before its first \\item"), t("Every entry of a list starts with \\item, and a list needs at least one."));
  if (/There's no line here to end/.test(message)) return out(t("A \\\\ with nothing before it"), t("For space between paragraphs leave a blank line, or use \\bigskip."));
  if (/Double (super|sub)script/.test(message)) return out(t("Two exponents or two indices in a row"), t("Group them with braces: x^{a^b} or x_{ij}."));
  if ((x = m(/Option clash for package (\S+?)\./))) return out(t("The package {name} is loaded twice with different options", { name: x[1] }), t("Keep one \\usepackage line with all the options."));
  if (/Can be used only in preamble/.test(message)) return out(t("This command belongs in the setup"), t("Move it above \\begin{document}."));
  if (/no legal \\end found|Emergency stop/.test(message)) return out(t("LaTeX gave up here"), t("Usually an earlier mistake is the reason, such as a missing \\end{document} or an open brace. Fix the first problem of the list first."));
  if ((x = m(/(?:Reference|Hyper reference) [`'](.+?)'.*undefined/))) return out(t("No label is called {name}", { name: x[1] }), t("Add \\label{{name}} at the place to refer to, or pick another label.", { name: x[1] }));
  if ((x = m(/Citation [`'](.+?)'.*undefined/))) return out(t("No source is called {name}", { name: x[1] }), t("Add it to the bibliography file, or correct the key."));
  if ((x = m(/Label [`'](.+?)' multiply defined/))) return out(t("The label {name} is used twice", { name: x[1] }), t("Give one of the two places another name."));
  return out(message.replace(/^(LaTeX|Package \w+) (Error|Warning): /, ""));
}

// What can be seen without building: { from, to, severity, title, help, fixes }.
export function checkText(state, project) {
  const p = parsed(state.doc);
  const out = [];
  const add = (from, to, severity, title, help = "", fixes = []) => out.push({ from, to: Math.max(to, from + 1), severity, title, help, fixes, live: true });
  for (const x of p.problems.slice(0, 50)) {
    if (x.code === "open-env") add(x.from, x.to, "error", t("\\begin{{name}} has no \\end", { name: x.name }), t("Every \\begin needs an \\end with the same name."), [{ label: t("Add \\end{{name}}", { name: x.name }), close: x }]);
    else if (x.code === "extra-end") add(x.from, x.to, "error", t("\\end{{name}} has no \\begin", { name: x.name }), t("Every \\begin needs an \\end with the same name."), [{ label: t("Remove it"), remove: [x.from, x.to] }]);
    else if (x.code === "open-math") add(x.from, x.to, "error", t("This formula isn't closed"), t("Add another {mark} where it ends. For a dollar sign write \\$.", { mark: { "\\[": "\\]", "\\(": "\\)" }[x.name] ?? x.name }), x.name === "$" ? [{ label: t("Write \\$"), insert: [x.from, "\\"] }] : []);
    else if (x.code === "extra-brace") add(x.from, x.to, "error", t("A } too many"), t("Remove it, or add the { it belongs to."), [{ label: t("Remove it"), remove: [x.from, x.to] }]);
    else if (x.code === "open-brace") add(x.from, x.to, "error", t("A { isn't closed"), t("Add the missing } where the argument ends."));
  }
  if (project && !project.known) return out;
  const all = allLabels(p);
  const labels = new Set(all.map((l) => l.id));
  for (const r of p.refs) for (const x of r.ids) {
    if (labels.has(x.id) || x.id.includes("#")) continue;
    const near = closest(x.id, labels);
    add(x.from, x.to, "warning", t("No label is called {name}", { name: x.id }), near ? t("Did you mean {near}?", { near }) : t("Add \\label{{name}} at the place to refer to, or pick another label.", { name: x.id }), near ? [{ label: t("Change to {name}", { name: near }), swap: [x.from, x.to, near] }] : []);
  }
  const seen = new Set();
  for (const l of p.labels) {
    if (seen.has(l.id)) add(l.pos, l.pos + 7 + l.id.length + 1, "warning", t("The label {name} is used twice", { name: l.id }), t("Give one of the two places another name."));
    seen.add(l.id);
  }
  const sources = allSources(state);
  const cite = p.cites.find((c) => c.cmd !== "nocite");
  const bib = cite && !p.includes.length ? project?.files.find((f) => /\.bib$/i.test(f)) : null;
  if (bib && bibliographyChange(state, bib)) add(cite.from, cite.to, "warning", t("The bibliography isn't printed anywhere"), t("Citations show as [?] until the document says where its bibliography goes."), [{ label: t("Add the bibliography from {file}", { file: bib }), bibliography: bib }]);
  if (sources.size) {
    for (const c of p.cites) for (const x of c.ids) {
      if (x.id === "*" || sources.has(x.id)) continue;
      const near = closest(x.id, sources.keys());
      add(x.from, x.to, "warning", t("No source is called {name}", { name: x.id }), near ? t("Did you mean {near}?", { near }) : t("Add it to the bibliography file, or correct the key."), near ? [{ label: t("Change to {name}", { name: near }), swap: [x.from, x.to, near] }] : []);
    }
  }
  for (const m of p.math) {
    if (m.display || p.text[m.from] !== "$") continue;
    // "costs $5 and $6": two prices, not a formula.
    const body = p.text.slice(m.bodyFrom, m.bodyTo);
    if (/^\d[\d.,]*\s+[a-z]{2,}[\s\S]*\s$/i.test(body)) add(m.from, m.to, "warning", t("Is this a formula?"), t("Text between two $ signs is set as math. For dollar signs write \\$."), [{ label: t("Write \\$"), dollars: [m.from, m.bodyTo] }]);
  }
  return out;
}

// The errors of the last build. The ones of this file get a place in the text.
export function buildProblems(state, diagnostics, path) {
  const out = [];
  const name = path.split("/").pop();
  for (const d of diagnostics) {
    if (/^LaTeX Warning: There were (undefined|multiply)/.test(d.message)) continue; // each is listed by itself
    // TeX closes a formula it opened itself at the end of the paragraph, and says so again.
    const last = out[out.length - 1];
    if (/^Missing \$ inserted/.test(d.message) && last?.raw === d.message && !last.again && d.line - last.line <= 3) { last.again = true; continue; }
    const x = explain(d.message, d.context);
    const here = !d.file || d.file === name;
    const item = { severity: d.severity === "error" ? "error" : "warning", ...x, raw: d.message, file: here ? "" : d.file, line: d.line ?? null };
    if (here && d.line && d.line <= state.doc.lines) {
      const line = state.doc.line(d.line);
      let from = line.from + (/^\s*/.exec(line.text)[0].length), to = line.to;
      const command = d.context && /(\\[a-zA-Z@]+)\s*$/.exec(d.context)?.[1];
      const at = command ? line.text.indexOf(command) : -1;
      if (at >= 0) { from = line.from + at; to = from + command.length; }
      Object.assign(item, { from, to: Math.max(from, to) });
    }
    out.push(item);
  }
  return out;
}

export function applyFix(view, problem, fix, { project = null, elsewhere = null } = {}) {
  if (view.state.readOnly) return;
  const go = (changes) => view.dispatch({ changes, userEvent: "input", scrollIntoView: true });
  if (fix.packages) ensurePackages(view, fix.packages, { project, elsewhere });
  else if (fix.bibliography) { const change = bibliographyChange(view.state, fix.bibliography); if (change) go(change); }
  else if (fix.remove) go({ from: fix.remove[0], to: fix.remove[1] });
  else if (fix.insert) go({ from: fix.insert[0], insert: fix.insert[1] });
  else if (fix.swap) go({ from: fix.swap[0], to: fix.swap[1], insert: fix.swap[2] });
  else if (fix.dollars) go(fix.dollars.map((from) => ({ from, insert: "\\" })));
  else if (fix.close) {
    // Before the \end of what is around it, or after its text's last line.
    const p = parsed(view.state.doc);
    const outer = p.envs.filter((e) => e.closed && e.from < fix.close.from && e.bodyTo > fix.close.from).pop();
    const at = outer ? outer.bodyTo : p.bodyEnd;
    const line = view.state.doc.lineAt(at);
    const indent = /^\s*/.exec(view.state.doc.lineAt(fix.close.from).text)[0];
    const start = line.text.slice(0, at - line.from).trim() ? at : line.from;
    go({ from: start, insert: `${start === at && start !== line.from ? "\n" : ""}${indent}\\end{${fix.close.name}}\n` });
  } else if (problem.from !== undefined && (fix.replace || fix.escape)) {
    const line = view.state.doc.lineAt(problem.from);
    const [a, b] = fix.replace ?? [fix.escape, `\\${fix.escape}`];
    let at = line.text.indexOf(a, problem.from - line.from);
    if (at < 0) at = line.text.indexOf(a);
    if (fix.escape) { const m = new RegExp(`(?<!\\\\)${fix.escape}`).exec(line.text); at = m ? m.index : -1; }
    if (at >= 0) go({ from: line.from + at, to: line.from + at + a.length, insert: b });
  }
  view.focus();
}

// -- In the text ------------------------------------------------------------------------------------
class Marker extends GutterMarker {
  constructor(severity, title) { super(); this.severity = severity; this.title = title; }
  eq(o) { return o.severity === this.severity && o.title === this.title; }
  toDOM() { return el("span", { class: `cm-problem-mark ${this.severity}`, title: this.title }, this.severity === "error" ? "●" : "▲"); }
}

const field = StateField.define({
  create: () => ({ list: [], deco: Decoration.none, marks: RangeSet.empty }),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setProblems)) return place(tr.state, e.value);
    if (!tr.docChanged) return value;
    const list = value.list.map((x) => (x.from === undefined ? x : { ...x, from: tr.changes.mapPos(x.from, 1), to: tr.changes.mapPos(x.to, -1) })).filter((x) => x.from === undefined || x.to >= x.from);
    return { list, deco: value.deco.map(tr.changes), marks: value.marks.map(tr.changes) };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});
function place(state, list) {
  const placed = list.filter((x) => x.from !== undefined && x.to <= state.doc.length).sort((a, b) => a.from - b.from);
  const deco = placed.filter((x) => x.to > x.from).map((x) => Decoration.mark({ class: `cm-problem ${x.severity}` }).range(x.from, x.to));
  const lines = new Map();
  for (const x of placed) {
    const { from } = state.doc.lineAt(x.from);
    const at = lines.get(from) ?? { severity: "warning", titles: [] };
    if (x.severity === "error") at.severity = "error";
    at.titles.push(x.title);
    lines.set(from, at);
  }
  return { list, deco: Decoration.set(deco, true), marks: RangeSet.of([...lines].sort((a, b) => a[0] - b[0]).map(([from, x]) => new Marker(x.severity, x.titles.join("\n")).range(from))) };
}

const card = (view, x, fix) => el("div", { class: "cm-problem-card" }, el("strong", {}, x.title), x.help ? el("p", {}, x.help) : null,
  x.raw && x.raw !== x.title ? el("p", { class: "muted cm-problem-raw" }, x.raw) : null,
  x.fixes.length && !view.state.readOnly ? el("div", { class: "row" }, x.fixes.map((f) => el("button", { type: "button", onclick: () => fix(x, f) }, f.label))) : null);

// The problems of a document: finds them while typing, takes the build's, and lists both.
export class LatexProblems {
  constructor({ path, project, elsewhere, host, onJump, onCount }) {
    Object.assign(this, { path, project, elsewhere, host, onJump, onCount });
    this.view = null;
    this.build = [];
    this.timer = null;
  }
  extension() {
    return [field, gutter({ class: "cm-problem-gutter", markers: (v) => v.state.field(field).marks }),
      hoverTooltip((view, pos) => {
        const found = view.state.field(field).list.filter((x) => x.from <= pos && pos <= x.to);
        if (!found.length) return null;
        return { pos: Math.min(...found.map((x) => x.from)), end: Math.max(...found.map((x) => x.to)), above: true,
                 create: () => ({ dom: el("div", { class: "cm-problem-cards" }, found.slice(0, 4).map((x) => card(view, x, (a, f) => this.fix(a, f)))) }) };
      }, { hoverTime: 250 })];
  }
  attach(view) { this.view = view; this.check(); }
  soon() { clearTimeout(this.timer); this.timer = setTimeout(() => this.check(), 700); }
  rendered(diagnostics) {
    this.build = buildProblems(this.view.state, diagnostics, this.path);
    this.check();
  }
  check() {
    if (!this.view) return;
    // The build's problems have moved with the text since.
    const old = this.view.state.field(field).list.filter((x) => !x.live);
    const build = old.length && this.build.placed ? old : this.build;
    this.build = build;
    this.build.placed = true;
    const live = checkText(this.view.state, this.project);
    // The build says the same in its own words: once is enough.
    const same = (x) => live.some((l) => l.title === x.title || (l.severity === "error" && x.from !== undefined && l.from >= x.from && l.to <= x.to));
    this.list = [...live, ...build.filter((x) => !same(x))].sort((a, b) => (b.severity === "error") - (a.severity === "error") || (a.from ?? 1e12) - (b.from ?? 1e12));
    this.view.dispatch({ effects: setProblems.of(this.list) });
    this.onCount?.(this.list.filter((x) => x.severity === "error").length, this.list.length);
    if (!this.host.hidden) this.show();
  }
  fix(x, f) {
    const now = this.view.state.field(field).list.find((o) => o.title === x.title && o.raw === x.raw && (o.from === x.from || o.raw)) ?? x;
    applyFix(this.view, now, f, { project: this.project, elsewhere: this.elsewhere });
    this.build = this.view.state.field(field).list.filter((o) => !o.live && !(o.title === x.title && o.raw === x.raw));
    this.build.placed = false;
    this.check();
  }
  toggle(on = this.host.hidden) {
    this.host.hidden = !on;
    if (on) this.show();
    return on;
  }
  show() {
    const { state } = this.view;
    const placed = this.view.state.field(field).list;
    this.host.replaceChildren(
      el("div", { class: "latex-problems-head" }, el("strong", {}, t("Problems")), el("span", { class: "spacer" }), el("button", { type: "button", class: "link", onclick: () => this.toggle(false) }, t("Close"))),
      placed.length ? el("ul", { class: "plain" }, placed.slice(0, 60).map((x) => {
        const line = x.from === undefined ? x.line : state.doc.lineAt(Math.min(x.from, state.doc.length)).number;
        const where = x.file ? t("{file}, line {line}", { file: x.file, line: x.line ?? "?" }) : line ? t("Line {line}", { line }) : "";
        return el("li", { class: `is-${x.severity}` }, el("div", { class: "latex-problem" }, card(this.view, x, (a, f) => this.fix(a, f)),
          where ? el("button", { type: "button", class: "link", onclick: () => this.onJump(x, line) }, where) : null));
      })) : el("p", { class: "muted" }, t("No problems found.")));
  }
}
