// Inserting LaTeX without knowing it (ARCHITECTURE.md §6.3): popovers and menus for headings, links,
// footnotes, tables, figures, equations, references and citations, a start for an empty document,
// and the "/" menu. Each writes ordinary LaTeX and loads the packages it needs.
import { EditorSelection } from "codemirror";
import { el, t, toast } from "../ui/dom.js";
import { fold, scoreItem } from "./citations.js";
import { Popover, blockInsertion, normalizeUrl } from "./insert-tools.js";
import { bibliographyChange, ensurePackages, headingAt, setHeading, toggleEnv, toggleList } from "./latex-commands.js";
import { allLabels, allSources, applyEnvironment, labelName, slugOf } from "./latex-complete.js";
import { ENV_BY_NAME, STARTERS, hasPackage } from "./latex-data.js";
import { inMath, mathAt, parsed } from "./latex-parse.js";
import { decodeText, encodeText, tableText } from "./latex-table.js";
import { mathPalette, parseSnippet } from "./math-palette.js";
import { focusWidget } from "./latex-visual.js";

export const HEADINGS = [["", "Normal text"], ["part", "Part"], ["chapter", "Chapter"], ["section", "Section"], ["subsection", "Subsection"],
  ["subsubsection", "Subsubsection"], ["paragraph", "Paragraph heading"]];
const WITH_CHAPTERS = /^(report|book|memoir|scrreprt|scrbook)$/;

export class LatexTools {
  constructor({ view, host, readOnly = () => false, project, visual = () => true, images = null, elsewhere = null }) {
    Object.assign(this, { view, readOnly, project, visual, images, elsewhere });
    this.pop = new Popover(host);
  }

  get locked() { return this.readOnly(this.view.state); }
  done(refocus) { if (refocus !== false) this.view.focus(); }
  caret() {
    const { view } = this;
    const pos = view.state.selection.main.head;
    const c = view.coordsAtPos(pos) ?? view.coordsAtPos(Math.max(0, pos - 1));
    if (c) return c;
    const r = view.contentDOM.getBoundingClientRect();
    return { left: r.left + 16, right: r.left + 16, top: r.top, bottom: r.top + 20 };
  }
  packages(names, options) { return ensurePackages(this.view, names, { options, project: this.project, elsewhere: this.elsewhere }); }
  open(options) { this.pop.open({ onClose: (r) => this.done(r), ...options, anchor: options.anchor ?? this.caret() }); }

  // Where text goes: never into the preamble or past \end{document}.
  place() {
    const { state } = this.view;
    const p = parsed(state.doc);
    const { from } = state.selection.main;
    if ((!p.hasClass || from >= p.preambleEnd) && from <= p.bodyEnd) return;
    const at = from > p.bodyEnd ? p.bodyEnd : Math.min(state.doc.length, state.doc.lineAt(p.preambleEnd).to + 1);
    this.view.dispatch({ selection: { anchor: at } });
  }
  insert(text, select = null) {
    this.place();
    const range = this.view.state.selection.main;
    const at = select ?? [text.length, text.length];
    this.view.dispatch({ changes: { from: range.from, to: range.to, insert: text }, selection: EditorSelection.range(range.from + at[0], range.from + at[1]), scrollIntoView: true, userEvent: "input" });
    this.view.focus();
  }
  // A tie before a number or citation that would otherwise stick to the word before it.
  gap() {
    const { from } = this.view.state.selection.main;
    return /[\p{L}\p{N})}.,;:]$/u.test(this.view.state.sliceDoc(Math.max(0, from - 2), from)) ? "~" : "";
  }
  block(text) {
    this.place();
    const spec = blockInsertion(this.view.state, text);
    this.view.dispatch({ ...spec, scrollIntoView: true, userEvent: "input" });
    return spec.changes.from + spec.changes.insert.indexOf(text);
  }

  menu(anchor, items, label = t("Insert")) {
    this.open({ anchor, label, content: el("div", { class: "actions-list dw-insert-menu", role: "menu" },
      items.map(([name, hint, run, pressed]) => el("button", { type: "button", role: "menuitem", "aria-current": pressed ? "true" : null,
                                                               onclick: () => { this.pop.close(false); run(anchor); } },
        el("span", {}, name), hint ? el("span", { class: "muted dw-menu-hint" }, hint) : null))) });
  }

  headingChoices() {
    const root = this.project?.preamble(parsed(this.view.state.doc)) ?? parsed(this.view.state.doc);
    const chapters = WITH_CHAPTERS.test(root.docClass) || parsed(this.view.state.doc).headings.some((h) => h.cmd === "chapter");
    return HEADINGS.filter(([cmd]) => chapters || (cmd !== "chapter" && cmd !== "part"));
  }
  headings(anchor) {
    if (this.locked) return;
    const now = headingAt(this.view.state, this.view.state.selection.main.head)?.cmd ?? "";
    this.menu(anchor, this.headingChoices().map(([cmd, label]) => [t(label), cmd ? `\\${cmd}` : "", () => { setHeading(cmd)(this.view); this.view.focus(); }, cmd === now]), t("Heading"));
  }

  // -- Links and footnotes ------------------------------------------------------
  link(anchor = null) {
    if (this.locked) return;
    const { view } = this;
    const { state } = view;
    const range = state.selection.main;
    const existing = parsed(state.doc).items.find((i) => i.type === "link" && i.from <= range.from && range.to <= i.to) ?? null;
    const picked = existing ? state.sliceDoc(existing.open, existing.close) : state.sliceDoc(range.from, range.to);
    const isUrl = /^\s*(https?:\/\/|www\.)\S+\s*$/i.test(picked);
    const text = el("input", { value: decodeText(existing && existing.url === picked ? "" : isUrl ? "" : picked), autocomplete: "off" });
    const url = el("input", { type: "url", inputmode: "url", autocomplete: "off", spellcheck: "false", placeholder: "https://", value: existing?.url.replace(/\\([%#&_])/g, "$1") ?? (isUrl ? picked.trim() : "") });
    const target = existing ?? { from: range.from, to: range.to };
    const apply = () => {
      const href = normalizeUrl(url.value).replace(/(?<!\\)[%#]/g, "\\$&").replace(/[{}\s]/g, (c) => `\\%${c.charCodeAt(0).toString(16).toUpperCase()}`);
      const label = encodeText(text.value.trim());
      const insert = !href ? label : label ? `\\href{${href}}{${label}}` : `\\url{${href.replace(/\\([%#])/g, "$1")}}`;
      this.pop.close(false);
      const shift = href ? this.packages(["hyperref"]) : 0;
      view.dispatch({ changes: { from: target.from + shift, to: target.to + shift, insert }, selection: { anchor: target.from + shift + insert.length }, scrollIntoView: true, userEvent: "input" });
      view.focus();
    };
    const form = el("form", { class: "form dw-link-form", novalidate: true, onsubmit: (e) => { e.preventDefault(); apply(); } },
      el("label", {}, t("Text"), text), el("label", {}, t("Address"), url),
      el("div", { class: "buttons" },
        existing ? el("button", { type: "button", class: "danger", onclick: () => { url.value = ""; if (!text.value) text.value = existing.url; apply(); } }, t("Remove link")) : null,
        existing && /^(https?|mailto):/i.test(existing.url) ? el("a", { class: "button", href: existing.url, target: "_blank", rel: "noopener noreferrer" }, t("Open")) : null,
        el("button", { type: "button", onclick: () => this.pop.close(true) }, t("Cancel")),
        el("button", { type: "submit", class: "primary" }, existing ? t("Save") : t("Add link"))));
    this.open({ anchor, content: form, label: t("Link") });
    (text.value && !url.value ? url : text).focus();
  }

  // A new footnote, or the one at *at*.
  note({ anchor = null, at = null } = {}) {
    const { view } = this;
    const find = () => (at === null ? null : parsed(view.state.doc).items.find((i) => i.type === "note" && i.from === at) ?? null);
    const existing = find();
    if (this.locked && !existing) return;
    const area = el("textarea", { rows: 4, "aria-label": t("Footnote text"), placeholder: t("Footnote text"), disabled: this.locked });
    area.value = existing ? decodeText(view.state.sliceDoc(existing.open, existing.close)) : "";
    const save = () => {
      const text = encodeText(area.value.trim());
      const now = find();
      this.pop.close(false);
      if (now && text) view.dispatch({ changes: { from: now.open, to: now.close, insert: text }, userEvent: "input" });
      else if (now) view.dispatch({ changes: { from: now.from, to: now.to }, userEvent: "delete" });
      else if (text) {
        const pos = view.state.selection.main.to;
        const insert = `\\footnote{${text}}`;
        view.dispatch({ changes: { from: pos, insert }, selection: { anchor: pos + insert.length }, scrollIntoView: true, userEvent: "input" });
      }
      view.focus();
    };
    area.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } });
    this.open({ anchor, label: t("Footnote"), content: el("form", { class: "form", onsubmit: (e) => { e.preventDefault(); save(); } }, el("h3", {}, t("Footnote")), area,
      el("div", { class: "buttons" },
        existing && !this.locked ? el("button", { type: "button", class: "danger", onclick: () => { area.value = ""; save(); } }, t("Delete")) : null,
        el("button", { type: "button", onclick: () => this.pop.close(true) }, this.locked ? t("Close") : t("Cancel")),
        this.locked ? null : el("button", { type: "submit", class: "primary" }, existing ? t("Save") : t("Add footnote")))) });
    area.focus();
  }

  // -- Tables and figures ----------------------------------------------------------
  table(anchor) {
    if (this.locked) return;
    const { view } = this;
    const MAX = 8;
    const size = el("p", { class: "muted dw-grid-label", "aria-live": "polite" }, t("Pick a size"));
    const cells = [];
    const grid = el("div", { class: "dw-grid", role: "grid", "aria-label": t("Table size") });
    const mark = (r, c) => {
      for (const cell of cells) cell.classList.toggle("on", cell.dataset.r <= r && cell.dataset.c <= c);
      size.textContent = t("{cols} × {rows} table", { cols: c, rows: r });
    };
    const pick = (r, c) => {
      this.pop.close(false);
      this.packages(["booktabs"]);
      const at = this.block(tableText(r, c, { caption: t("Caption"), label: `tab:${this.freeLabel("tab", "table")}`, header: (i) => t("Column {n}", { n: i + 1 }), booktabs: hasPackage(this.project.preamble(parsed(view.state.doc)), "booktabs") }));
      if (this.visual()) focusWidget(view, view.state.doc.lineAt(at).from, ".cm-latex-table-caption");
      else view.focus();
    };
    for (let r = 1; r <= MAX; r++) {
      for (let c = 1; c <= MAX; c++) {
        const cell = el("button", { type: "button", class: "dw-grid-cell", "data-r": r, "data-c": c, "aria-label": t("{cols} × {rows} table", { cols: c, rows: r }),
                                    onmouseenter: () => mark(r, c), onfocus: () => mark(r, c), onclick: () => pick(r, c) });
        cells.push(cell);
        grid.append(cell);
      }
    }
    grid.addEventListener("keydown", (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: MAX, ArrowUp: -MAX }[e.key];
      const at = cells.indexOf(document.activeElement);
      if (at >= 0 && step && cells[at + step]) { e.preventDefault(); cells[at + step].focus(); }
    });
    this.open({ anchor, label: t("Table"), content: el("div", { class: "dw-table-pick" }, grid, size, el("p", { class: "muted hint" }, t("The first row is the header. In a table, Tab goes to the next cell."))) });
  }
  freeLabel(prefix, stem) {
    const used = new Set(allLabels(parsed(this.view.state.doc)).map((l) => l.id));
    for (let n = 1; ; n++) if (!used.has(`${prefix}:${stem}-${n}`)) return `${stem}-${n}`;
  }

  // A picture: one of the project's, or a new one from this device.
  async figure(anchor) {
    if (this.locked) return;
    await this.project?.refresh();
    const files = this.project?.images() ?? [];
    if (!files.length) { this.upload(); return; }
    this.menu(anchor ?? this.caret(), [
      ...(this.images ? [[t("Upload a picture…"), "PNG, JPEG, PDF", () => this.upload()]] : []),
      ...files.slice(0, 40).map((path) => [path, "", () => this.placeFigure(path)])], t("Image"));
  }
  upload() { this.place(); this.images?.pick(this.view); }
  placeFigure(path) {
    this.packages(["graphicx"]);
    const label = slugOf(path.split("/").pop().replace(/\.[^.]*$/, "")) || "figure";
    const at = this.block(`\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${path}}\n  \\caption{${t("Caption")}}\n  \\label{fig:${label}}\n\\end{figure}`);
    this.figureInserted(at);
  }
  // The caption of a new figure is ready to be typed over.
  figureInserted(at) {
    if (this.visual()) focusWidget(this.view, this.view.state.doc.lineAt(at).from, ".cm-figure-caption");
    else this.view.focus();
  }

  // -- Math --------------------------------------------------------------------------
  math(anchor) {
    if (this.locked) return;
    this.open({ anchor, wide: true, label: t("Math"), content: mathPalette({ onPick: (item, display) => { this.pop.close(false); this.insertMath(item, display); } }) });
  }
  insertMath(item, display = null) {
    const { view } = this;
    this.place();
    const { text, select } = parseSnippet(item.tex);
    this.neededFor(text);
    const p = parsed(view.state.doc);
    const now = view.state.selection.main;
    const m = mathAt(p, now.from);
    if (m && now.from >= m.bodyFrom && now.to <= m.bodyTo) { this.insert(text, select); return; }
    // \begin{align} and the like are display math by themselves.
    const own = /^\s*\\begin\{(align|gather|equation|multline)\*?\}/.test(text);
    if (own) { const at = this.block(text); view.dispatch({ selection: EditorSelection.range(at + select[0], at + select[1]) }); view.focus(); return; }
    if (display ?? Boolean(item.block)) {
      const at = this.block(`\\begin{equation}\n  ${text.replace(/\n/g, "\n  ")}\n\\end{equation}`);
      const lead = "\\begin{equation}\n  ".length;
      const indent = (n) => n + (text.slice(0, n).match(/\n/g) ?? []).length * 2;
      view.dispatch({ selection: EditorSelection.range(at + lead + indent(select[0]), at + lead + indent(select[1])) });
      view.focus();
      return;
    }
    this.insert(`$${text}$`, [select[0] + 1, select[1] + 1]);
  }
  neededFor(tex) {
    const names = [];
    if (/\\(mathbb|mathfrak|therefore|because)/.test(tex)) names.push("amssymb");
    if (/\\begin\{|\\(text|binom|dfrac|lvert|lVert|operatorname|overset|implies|iff)\b/.test(tex)) names.push("amsmath");
    if (names.length) this.packages(names);
  }
  inlineMath() {
    if (this.locked) return;
    const { state } = this.view;
    const { from, to } = state.selection.main;
    if (inMath(parsed(state.doc), from)) return;
    const text = state.sliceDoc(from, to);
    this.insert(`$${text}$`, [1, 1 + text.length]);
  }
  equation() {
    if (this.locked) return;
    const text = "\\begin{equation}\n  \n\\end{equation}";
    const at = this.block(text);
    this.view.dispatch({ selection: { anchor: at + "\\begin{equation}\n  ".length } });
    this.view.focus();
  }

  // -- References and citations --------------------------------------------------------
  async crossRef(anchor) {
    if (this.locked) return;
    await this.project?.refresh();
    const { view } = this;
    const p = parsed(view.state.doc);
    const labels = allLabels(p).map((l) => ({ ...l, name: labelName(l) }));
    // Headings without a label can be referred to as well: they get one.
    const open = p.headings.filter((h) => !h.label && h.title);
    const pick = (l) => {
      this.pop.close(false);
      const text = l.kind === "equation" && hasPackage(this.project?.preamble(p) ?? p, "amsmath") ? `\\eqref{${l.id}}` : `\\ref{${l.id}}`;
      this.insert(this.gap() + text);
    };
    const pickHeading = (h) => {
      this.pop.close(false);
      const used = new Set(labels.map((l) => l.id));
      const stem = `${h.cmd === "chapter" ? "ch" : "sec"}:${slugOf(h.title) || "part"}`;
      let id = stem;
      for (let n = 2; used.has(id); n++) id = `${stem}-${n}`;
      const range = view.state.selection.main;
      const text = `${this.gap()}\\ref{${id}}`;
      const lab = `\\label{${id}}`;
      const start = range.from + (h.to <= range.from ? lab.length : 0);
      view.dispatch({ changes: [{ from: h.to, insert: lab }, { from: range.from, to: range.to, insert: text }], selection: { anchor: start + text.length }, scrollIntoView: true, userEvent: "input" });
      view.focus();
    };
    const search = el("input", { type: "search", placeholder: t("Search…"), "aria-label": t("Search"), autocomplete: "off", spellcheck: "false" });
    const list = el("ul", { class: "plain dw-xref-list" });
    const show = () => {
      const q = fold(search.value.trim());
      const row = (strong, muted, run) => el("li", {}, el("button", { type: "button", onclick: run }, el("strong", {}, strong), " ", el("span", { class: "muted" }, muted)));
      list.replaceChildren(
        ...labels.filter((l) => !q || fold(`${l.id} ${l.name}`).includes(q)).map((l) => row(l.name, l.file ? `${l.id} (${l.file})` : l.id, () => pick(l))),
        ...open.filter((h) => !q || fold(h.title).includes(q)).map((h) => row(`${t("Section")}${h.number ? ` ${h.number}` : ""}`, h.title, () => pickHeading(h))));
      if (!list.children.length) list.append(el("li", { class: "muted" }, t("Nothing found.")));
    };
    search.addEventListener("input", show);
    search.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); list.querySelector("button")?.click(); } });
    show();
    this.open({ anchor, wide: true, label: t("Cross-reference"), content: labels.length || open.length
      ? el("div", { class: "dw-xref" }, el("p", { class: "muted hint" }, t("Refer to it by its number, such as “Figure 2”. The number follows the document.")), search, list)
      : el("div", { class: "dw-xref" }, el("p", {}, t("Nothing to refer to yet.")), el("p", { class: "muted hint" }, t("Add a heading, a figure, a table or an equation first."))) });
  }

  async cite(anchor) {
    if (this.locked) return;
    await this.project?.refresh();
    const { view } = this;
    const sources = [...allSources(view.state).values()];
    const p = parsed(view.state.doc);
    const root = this.project?.preamble(p) ?? p;
    const style = [["\\cite", t("Usual form")],
      ...(hasPackage(root, "biblatex") ? [["\\parencite", t("In parentheses")], ["\\textcite", t("Author in the text")], ["\\footcite", t("In a footnote")]] : []),
      ...(hasPackage(root, "natbib") ? [["\\citep", t("In parentheses")], ["\\citet", t("Author in the text")]] : [])];
    const how = el("select", { "aria-label": t("Form of the citation") }, style.map(([v, l]) => el("option", { value: v }, l)));
    const pages = el("input", { placeholder: t("Page, e.g. 12–14"), "aria-label": t("Page"), autocomplete: "off" });
    const search = el("input", { type: "search", placeholder: t("Author, title, year…"), "aria-label": t("Search sources"), autocomplete: "off", spellcheck: "false" });
    const list = el("ul", { class: "plain dw-xref-list" });
    const pick = (item) => {
      this.pop.close(false);
      const note = pages.value.trim() ? `[${encodeText(pages.value.trim()).replace(/(\d)\s*[-–]\s*(\d)/g, "$1--$2").replace(/^(\d+)$/, "p.~$1").replace(/^(\d+--\d+)$/, "pp.~$1")}]` : "";
      const range = view.state.selection.main;
      // Within a citation, one more key.
      const inside = parsed(view.state.doc).cites.find((c) => c.from < range.from && range.from <= c.to);
      if (inside && inside.ids.length) {
        const end = inside.ids[inside.ids.length - 1].to;
        view.dispatch({ changes: { from: end, insert: `, ${item.id}` }, selection: { anchor: inside.to + item.id.length + 2 }, userEvent: "input" });
        view.focus();
        return;
      }
      this.insert(`${how.value === "\\footcite" ? "" : this.gap()}${how.value}${note}{${item.id}}`);
      // The first citation: the bibliography goes to the end.
      const file = item.source && /\.bib$/i.test(item.source) ? item.source : null;
      const change = file && !parsed(view.state.doc).includes.length ? bibliographyChange(view.state, file) : null;
      if (change) { view.dispatch({ changes: change, userEvent: "input.package" }); toast(t("The bibliography is printed at the end of the document.")); }
    };
    const show = () => {
      const q = fold(search.value.trim());
      const found = sources.map((item) => ({ item, s: scoreItem(q, { container: "", ...item }) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).slice(0, 50);
      list.replaceChildren(...found.map(({ item }) => el("li", {}, el("button", { type: "button", onclick: () => pick(item) }, el("strong", {}, item.label), " ", el("span", { class: "muted" }, item.title)))));
      if (!found.length) list.append(el("li", { class: "muted" }, t("Nothing found.")));
    };
    search.addEventListener("input", show);
    search.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); list.querySelector("button")?.click(); } });
    show();
    this.open({ anchor, wide: true, label: t("Citation"), content: sources.length
      ? el("div", { class: "dw-xref" }, search, el("div", { class: "row dw-cite-form" }, pages, style.length > 1 ? how : null), list)
      : el("div", { class: "dw-xref" }, el("p", {}, t("No sources yet.")), el("p", { class: "muted hint" }, t("Add a bibliography file (.bib) to the project, for example exported from Zotero; its sources show up here."))) });
    search.focus();
  }

  environment(name) {
    if (this.locked) return;
    this.place();
    const { state } = this.view;
    const line = state.doc.lineAt(state.selection.main.head);
    // On a line of its own.
    if (line.text.trim()) this.view.dispatch({ changes: { from: line.to, insert: "\n\n" }, selection: { anchor: line.to + 2 }, userEvent: "input" });
    const at = this.view.state.selection.main.head;
    applyEnvironment(this.view, ENV_BY_NAME.get(name), at, at);
    this.view.focus();
  }

  // -- The Insert menu, the "/" menu and an empty document ----------------------------------
  insertMenu(anchor) {
    this.menu(anchor, [
      [t("Footnote"), "\\footnote", (a) => this.note({ anchor: a })],
      [t("Cross-reference"), t("Figure 1, Table 2"), (a) => this.crossRef(a)],
      [t("Citation"), "\\cite", (a) => this.cite(a)],
      [t("Math"), t("Fractions, matrices, Greek letters"), (a) => this.math(a)],
      [t("Equation"), t("Numbered, on its own line"), () => this.equation()],
      [t("Table"), "", (a) => this.table(a)],
      [t("Program code"), "lstlisting", () => this.environment("lstlisting")],
      [t("Theorem"), "theorem", () => this.environment("theorem")],
      [t("New page"), "\\newpage", () => this.block("\\newpage")],
    ]);
  }

  inserts() {
    const x = (label, hint, run) => ({ label, hint, run });
    return [
      ...this.headingChoices().filter(([c]) => c && c !== "part").map(([cmd, label]) => x(t(label), `\\${cmd}`, (v) => setHeading(cmd)(v))),
      x(t("Bullet list"), "", (v) => toggleList("itemize")(v)), x(t("Numbered list"), "", (v) => toggleList("enumerate")(v)),
      x(t("Image"), t("Picture with a caption"), () => this.figure(this.caret())), x(t("Table"), "", () => this.table(this.caret())),
      x(t("Equation"), t("Numbered, on its own line"), () => this.equation()), x(t("Math"), t("Fractions, matrices, Greek letters"), () => this.math(this.caret())),
      x(t("Citation"), "", () => this.cite(this.caret())), x(t("Cross-reference"), "", () => this.crossRef(this.caret())), x(t("Footnote"), "", () => this.note({ anchor: this.caret() })),
      x(t("Blockquote"), "", (v) => toggleEnv("quote")(v)), x(t("Program code"), "", () => this.environment("lstlisting")), x(t("Theorem"), "", () => this.environment("theorem")),
      x(t("New page"), "", () => this.block("\\newpage")),
    ];
  }

  starters({ author = "", lang = "" } = {}) {
    const words = { title: t("Untitled"), author: encodeText(author) || t("Author"), introduction: t("Introduction"), background: t("Background"),
      abstract: t("One paragraph on the question, how you went about it and what you found."), write: t("Write here."), point: t("First point"),
      address: t("Your address"), recipient: t("Recipient"), opening: t("Dear Sir or Madam,"), closing: t("Yours sincerely,"),
      babel: { de: "\\usepackage[ngerman]{babel}\n", fr: "\\usepackage[french]{babel}\n", es: "\\usepackage[spanish]{babel}\n" }[lang.slice(0, 2)] ?? "" };
    const start = (s) => {
      const { text, select } = parseSnippet(s.text(words));
      this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: text }, userEvent: "input" });
      const p = parsed(this.view.state.doc);
      if (this.visual() && s.id !== "letter") {
        this.view.dispatch({ selection: { anchor: Math.min(this.view.state.doc.length, this.view.state.doc.lineAt(p.preambleEnd).to + 1) } });
        focusWidget(this.view, 0, ".cm-latex-title");
      } else {
        this.view.dispatch({ selection: EditorSelection.range(select[0], select[1]), scrollIntoView: true });
        this.view.focus();
      }
    };
    return el("div", { class: "cm-latex-start" }, el("p", {}, t("Start with")),
      el("div", { class: "cm-latex-start-list" }, STARTERS.map((s) => el("button", { type: "button", onclick: () => start(s) }, el("strong", {}, t(s.label)), el("span", { class: "muted" }, t(s.hint))))),
      el("p", { class: "muted" }, t("or just write. Type / at the start of a line to insert something, or \\ for a command.")));
  }
}
