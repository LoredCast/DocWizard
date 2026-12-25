// The visual view of LaTeX (ARCHITECTURE.md §6.3): the text as it reads. The preamble is a card with
// the title, author and date; headings, bold, lists, links and quotes look the part; math is drawn;
// figures show the picture and tables are typed into cell by cell; references and citations are
// chips. The text itself stays the LaTeX it is: what the cursor enters shows its code, and "Code"
// switches the whole view off.
//
// Two layers: a state field replaces what spans lines (preamble, displayed math, figures, tables),
// since only fields may; a view plugin draws the rest, for the visible lines only.
import { Decoration, EditorState, EditorView, StateEffect, StateField, Transaction, ViewPlugin, WidgetType, showTooltip, startCompletion } from "codemirror";
import { el, spaced, t } from "../ui/dom.js";
import { setLibrary } from "./citations.js";
import { allLabels, allSources } from "./latex-complete.js";
import { LIST_ENVS, TABLE_ENVS, envsAt, mathAt, parseLatex, parsed, plainText } from "./latex-parse.js";
import { addColumn, addRow, alignColumn, cellChange, decodeText, deleteColumn, deleteRow, encodeText, parseTable } from "./latex-table.js";
import { loadTemml, renderMath, temmlReady } from "./math.js";

export const showSetup = StateEffect.define(); // the preamble as code: true or false
export const showCode = StateEffect.define(); // the position of a block to show as code until the cursor leaves it
export const refreshLatex = StateEffect.define(); // the project index or the math renderer is ready

const base = (name) => name.replace(/\*$/, "");
const FIGURES = /^(figure|wrapfigure|SCfigure|sidewaysfigure)$/;
const TABLES = /^(table|sidewaystable)$/;

// -- What things are called ------------------------------------------------------------
const numbersHold = (p) => p.hasClass && !p.includes.length;

function refText(p, ref) {
  const labels = allLabels(p);
  const found = ref.ids.map((x) => labels.find((l) => l.id === x.id));
  const parts = ref.ids.map((x, i) => {
    const l = found[i];
    if (!l || !l.n || l.file || !numbersHold(p)) return x.id;
    if (ref.cmd === "eqref") return `(${l.n})`;
    if (/^(autoref|cref|Cref|vref)$/.test(ref.cmd)) return `${t({ figure: "Figure", table: "Table", equation: "Equation", section: "Section" }[l.kind] ?? "Item")} ${l.n}`;
    if (ref.cmd === "nameref") return l.caption || x.id;
    return ref.cmd === "pageref" ? x.id : l.n;
  });
  return { text: parts.join(", "), title: found.map((l, i) => (l ? l.caption || l.id : t("No label is called {name}", { name: ref.ids[i].id }))).join("\n"),
           missing: found.some((l) => !l) };
}

function citeText(state, cite) {
  const sources = allSources(state);
  const found = cite.ids.map((x) => sources.get(x.id));
  const names = cite.ids.map((x, i) => {
    const s = found[i];
    if (!s || x.id === "*") return x.id;
    if (/year/i.test(cite.cmd)) return s.year || s.label;
    if (/author/i.test(cite.cmd)) return s.authors?.join(", ") || s.label;
    return s.label;
  });
  const notes = cite.notes.filter(Boolean).map((n) => plainText(n));
  const pre = cite.notes.length === 2 && notes[0] ? `${notes.shift()} ` : "";
  return { text: `${pre}${names.join("; ")}${notes.length ? `, ${notes.join(", ")}` : ""}`,
           title: found.map((s, i) => (s ? `${s.label}: ${s.title}` : t("No source is called {name}", { name: cite.ids[i].id }))).join("\n"),
           missing: found.some((s, i) => !s && cite.ids[i].id !== "*") };
}

export function mathMacros(p, project) {
  const out = {};
  for (const m of (project ? project.macros(p) : p.macros).values()) out[`\\${m.name}`] = m.body;
  return out;
}

// Math as Temml takes it: without labels, and with the environment that lines it up.
export function mathSource(p, m) {
  let tex = p.text.slice(m.bodyFrom, m.bodyTo).replace(/\\label\s*\{[^{}]*\}/g, "").replace(/\\(eq)?ref\s*\{([^{}]*)\}/g, "\\text{$2}")
    .replace(/(?<!\\)%.*$/gm, "").trim();
  const env = base(m.env);
  if (/^(align|flalign|alignat|eqnarray)$/.test(env)) {
    if (env === "eqnarray") tex = tex.replace(/&\s*([^&\\]*?)\s*&/g, "&$1 ");
    tex = `\\begin{aligned}${tex}\\end{aligned}`;
  } else if (/^(gather|multline)$/.test(env)) tex = `\\begin{gathered}${tex}\\end{gathered}`;
  return tex;
}

// A piece of LaTeX as elements, for captions, cells and titles.
export function renderText(tex, ctx) {
  const p = parseLatex(tex);
  const out = document.createDocumentFragment();
  const STYLE = { strong: "strong", em: "em", underline: "u", code: "code", strike: "s", sup: "sup", sub: "sub", mark: "mark" };
  const walk = (parent, from, to) => {
    let pos = from;
    for (const item of p.items) {
      if (item.from < pos || item.to > to || item.to < 0) continue;
      if (item.from > pos) parent.append(p.text.slice(pos, item.from).replace(/[{}]/g, ""));
      pos = item.to;
      if (item.type === "char") parent.append(item.char);
      else if (item.type === "break") parent.append(el("br"));
      else if (item.type === "math") {
        if (temmlReady()) parent.append(renderMath(mathSource(p, item), false, ctx.macros));
        else parent.append(el("code", {}, p.text.slice(item.from, item.to)));
      } else if (item.type === "style" || item.type === "link" || item.type === "heading" || item.type === "caption") {
        const node = item.style === "quoted" ? el("span", {}) : el(STYLE[item.style] ?? "span", { class: item.style === "smallcaps" ? "cm-latex-smallcaps" : item.type === "link" ? "cm-md-link" : "" });
        if (item.style === "quoted") node.append("“");
        walk(node, item.open, item.close);
        if (item.style === "quoted") node.append("”");
        parent.append(node);
      } else if (item.type === "ref") parent.append(el("span", { class: "cm-cite-chip" }, ctx.ref ? ctx.ref(item) : item.ids.map((x) => x.id).join(", ")));
      else if (item.type === "cite") parent.append(el("span", { class: "cm-cite-chip" }, ctx.cite ? ctx.cite(item) : item.ids.map((x) => x.id).join("; ")));
      else if (item.type === "note") parent.append(el("sup", {}, "*"));
      else if (item.type !== "label" && item.type !== "setting") parent.append(p.text.slice(item.from, item.to));
    }
    if (pos < to) parent.append(p.text.slice(pos, to).replace(/[{}]/g, ""));
  };
  walk(out, 0, p.text.length);
  return out;
}

const contextOf = (view, ctx) => {
  const p = parsed(view.state.doc);
  return { macros: mathMacros(p, ctx.project), ref: (r) => refText(p, r).text, cite: (c) => citeText(view.state, c).text };
};

// A title without what only sets its look (colours, sizes, spacing), which would show as commands.
const forShow = (tex) => tex
  .replace(/\\(?:color|vspace|hspace|fontsize|setlength|rule)\*?\s*(?:\[[^\]]*\])?(?:\s*\{[^{}]*\})+/g, "")
  .replace(/\\(?:textcolor|colorbox)\s*(?:\[[^\]]*\])?\s*\{[^{}]*\}/g, "")
  .replace(/\\(?:Huge|huge|LARGE|Large|large|normalsize|small|footnotesize|scriptsize|tiny|bfseries|mdseries|itshape|slshape|scshape|upshape|sffamily|rmfamily|ttfamily|normalfont|selectfont|centering|par|protect|hfill|noindent|strut)(?![a-zA-Z])\s*/g, "")
  .replace(/\s*\\and(?![a-zA-Z])\s*/g, ", ");

// A caption's field takes on what its code says. While someone types in it only another person's
// change makes the two differ, and the cursor stays where it was.
function follow(field, tex) {
  if (field === document.activeElement && encodeText(field.value) === tex) return;
  const value = decodeText(tex.replace(/\s*\n\s*/g, " "));
  if (field.value === value) return;
  if (field !== document.activeElement) { field.value = value; return; }
  const before = field.value;
  let { selectionStart: a, selectionEnd: b } = field;
  let same = 0;
  while (same < Math.min(before.length, value.length) && before[same] === value[same]) same++;
  if (same < a) { const shift = value.length - before.length; a = Math.max(same, a + shift); b = Math.max(same, b + shift); }
  field.value = value;
  field.setSelectionRange(a, b);
}

// A caption with formatting shows formatted until someone types in it.
function dressed(field, tex, view, ctx) {
  const shown = field.parentNode?.querySelector(".cm-latex-dressed");
  shown?.remove();
  const plain = !/[\\$]/.test(decodeText(tex)) || field === document.activeElement;
  field.hidden = !plain;
  if (plain) return;
  const node = el("div", { class: "cm-latex-dressed", role: "button", tabindex: field.disabled ? null : "0", title: field.disabled ? "" : t("Click to edit"),
    onclick: () => { if (field.disabled) return; node.remove(); field.hidden = false; field.focus(); field.dispatchEvent(new Event("dw:fit")); },
    onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); node.click(); } } }, renderText(tex, contextOf(view, ctx)));
  field.after(node);
}

const fitField = (area) => { area.style.height = "auto"; if (area.scrollHeight) area.style.height = `${area.scrollHeight}px`; };

// Runs *find* right away, so nothing typed meanwhile gets lost; once more after the next frame when
// the block wasn't drawn yet (*find* says whether it was).
let drawing = 0;
function onceDrawn(find) {
  const mine = ++drawing;
  if (!find()) requestAnimationFrame(() => { if (mine === drawing) find(); });
}

// Focus for a widget that was just put in: the field *selector* within the block at a position.
export function focusWidget(view, pos, selector) {
  onceDrawn(() => {
    for (const node of view.contentDOM.querySelectorAll("[data-latex-block]")) {
      const at = view.posAtDOM(node);
      if (Math.abs(at - pos) > 1) continue;
      const field = node.querySelector(selector);
      if (field?.hidden) node.querySelector(".cm-latex-dressed")?.click();
      field?.focus();
      field?.select?.();
      return Boolean(field);
    }
    return false;
  });
}

// -- Block widgets -----------------------------------------------------------------------
class SetupCard extends WidgetType {
  constructor(p, locked, ctx) {
    super();
    this.ctx = ctx;
    this.locked = locked;
    this.values = ["title", "author", "date"].map((k) => p[k]?.value ?? null);
    this.docClass = p.docClass;
    this.options = p.classOptions;
    this.packages = [...p.packages];
  }
  eq(o) { return o.locked === this.locked && o.docClass === this.docClass && o.options === this.options && String(o.packages) === String(this.packages) && JSON.stringify(o.values) === JSON.stringify(this.values); }
  summary() {
    const n = this.packages.length;
    return spaced(this.docClass, this.options, !n ? "" : n === 1 ? t("1 package") : t("{n} packages", { n }));
  }
  toDOM(view) {
    const field = (name, i, label) => {
      const value = this.values[i];
      const today = value?.trim() === "\\today";
      const input = el("textarea", {
        class: `cm-latex-${name}`, rows: "1", "data-part": name, "aria-label": label, placeholder: today ? t("Today's date") : label, disabled: this.locked, autocomplete: "off",
        onchange: () => this.set(view, name, input.value),
        oninput: () => fitField(input),
        onblur: () => dressed(input, forShow(parsed(view.state.doc)[name]?.value ?? ""), view, this.ctx),
        onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); input.blur(); view.focus(); } },
      });
      input.value = value === null || today ? "" : decodeText(value.replace(/\s*\n\s*/g, " "));
      input.addEventListener("dw:fit", () => fitField(input));
      const box = el("div", { class: "cm-latex-setup-part" }, input);
      if (!today) dressed(input, forShow(value ?? ""), view, this.ctx);
      requestAnimationFrame(() => fitField(input));
      return box;
    };
    return el("div", { class: "cm-latex-setup", "data-latex-block": "setup", contenteditable: "false" },
      el("div", { class: "cm-latex-setup-head" },
        el("span", { class: "muted" }, ...this.summary()),
        el("button", { type: "button", class: "link", title: t("The commands before the text: kind of document, packages, your own commands"),
                       onclick: () => {
                         const p = parsed(view.state.doc);
                         view.dispatch({ effects: showSetup.of(true), selection: { anchor: Math.min(p.packageEnd > 0 ? p.packageEnd : 0, view.state.doc.length) } });
                         view.focus();
                       } }, t("Show the setup code"))),
      field("title", 0, t("Title")), field("author", 1, t("Author")), field("date", 2, t("Date")));
  }
  updateDOM(dom, view) {
    if (dom.dataset.latexBlock !== "setup") return false;
    ["title", "author", "date"].forEach((name, i) => {
      const input = dom.querySelector(`[data-part="${name}"]`);
      const value = this.values[i];
      const today = value?.trim() === "\\today";
      input.disabled = this.locked;
      if (input === document.activeElement) return;
      input.value = value === null || today ? "" : decodeText(value.replace(/\s*\n\s*/g, " "));
      dressed(input, today ? "" : forShow(value ?? ""), view, this.ctx);
      fitField(input);
    });
    dom.querySelector(".cm-latex-setup-head span").replaceChildren(...this.summary());
    return true;
  }
  set(view, name, typed) {
    const p = parsed(view.state.doc);
    const value = encodeText(typed.trim());
    const part = p[name];
    let change = null;
    if (part) {
      if (!value && part.value.trim() === "\\today") return;
      change = { from: part.open, to: part.close, insert: value };
    } else if (value) {
      const after = [p.title, p.author, p.date].filter(Boolean).pop()?.to ?? p.packageEnd;
      const at = view.state.doc.lineAt(Math.max(0, after)).to;
      change = { from: at, insert: `\n\\${name}{${value}}` };
    }
    if (change) view.dispatch({ changes: change, userEvent: "input" });
  }
  ignoreEvent() { return true; }
  get estimatedHeight() { return 170; }
}

class MathBlock extends WidgetType {
  constructor(tex, m, macros) { super(); this.tex = tex; this.label = m.label; this.n = m.n; this.macros = macros; this.key = JSON.stringify(macros); this.edit = m.bodyTo - m.from; this.ready = Boolean(temmlReady()); }
  eq(o) { return o.tex === this.tex && o.n === this.n && o.label === this.label && o.key === this.key && o.ready === this.ready; }
  toDOM(view) {
    const dom = el("div", { class: "cm-latex-equation", "data-latex-block": "math", title: this.label ? `${t("Label")}: ${this.label}` : "" });
    if (!this.tex) dom.append(el("span", { class: "muted" }, t("Empty equation")));
    else dom.append(temmlReady() ? renderMath(this.tex, true, this.macros) : el("code", {}, this.tex));
    if (this.n) dom.append(el("span", { class: "cm-latex-eqno" }, `(${this.n})`));
    dom.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const m = parsed(view.state.doc).math.find((x) => x.from >= view.posAtDOM(dom));
      if (!m) return;
      const body = view.state.sliceDoc(m.bodyFrom, m.bodyTo);
      view.dispatch({ selection: { anchor: m.bodyFrom + body.trimEnd().length } });
      view.focus();
    });
    return dom;
  }
  ignoreEvent() { return true; }
  get estimatedHeight() { return 56; }
}

const WIDTHS = [["0.25", "25 %"], ["0.5", "50 %"], ["0.8", "80 %"], ["1", "100 %"]];
export function imageWidth(options) {
  const m = /(?:^|,)\s*width\s*=\s*([\d.]*)\s*\\(?:line|text|column)width/.exec(options);
  if (m) return Math.min(1, Number(m[1] || 1) || 1);
  const s = /(?:^|,)\s*scale\s*=\s*([\d.]+)/.exec(options);
  return s ? Math.min(1, Number(s[1])) : null;
}

class FigureWidget extends WidgetType {
  constructor(fig, locked, ctx) { super(); this.fig = fig; this.locked = locked; this.ctx = ctx; this.ready = Boolean(temmlReady()); this.known = Boolean(ctx.project?.known); }
  eq(o) { return o.fig.source === this.fig.source && o.fig.n === this.fig.n && o.locked === this.locked && o.known === this.known; }
  now(view, dom) {
    const at = view.posAtDOM(dom);
    return figuresOf(parsed(view.state.doc)).find((f) => view.state.doc.lineAt(f.from).from === view.state.doc.lineAt(at).from) ?? null;
  }
  pictures() {
    return this.fig.images.map((image) => {
      const path = this.ctx.project ? this.ctx.project.resolveImage(image.path) : image.path;
      const box = el("div", { class: "cm-figure-img" });
      const width = imageWidth(image.options);
      if (width) box.style.maxWidth = `${width * 100}%`;
      const missing = (text) => box.replaceChildren(el("span", { class: "cm-latex-file" }, text));
      if (!path) missing(t("Picture not found: {path}", { path: image.path }));
      else if (!this.ctx.projectId || /\.(pdf|eps)$/i.test(path)) missing(`${path} (${t("shown in the preview")})`);
      else {
        const img = el("img", { src: `/api/projects/${this.ctx.projectId}/assets/${path.split("/").map(encodeURIComponent).join("/")}`, alt: "", loading: "lazy" });
        img.addEventListener("error", () => missing(t("Picture not found: {path}", { path: image.path })));
        box.append(img);
      }
      return box;
    });
  }
  toDOM(view) {
    const { fig } = this;
    const dom = el("figure", { class: "cm-figure cm-latex-figure", "data-latex-block": "figure", contenteditable: "false" });
    const fit = (area) => { area.style.height = "auto"; if (area.scrollHeight) area.style.height = `${area.scrollHeight}px`; };
    const caption = el("textarea", {
      class: "cm-figure-caption", rows: "1", placeholder: t("Caption"), "aria-label": t("Caption"), disabled: this.locked,
      oninput: () => {
        fit(caption);
        const now = this.now(view, dom);
        if (now?.caption) view.dispatch({ changes: { from: now.caption.open, to: now.caption.close, insert: encodeText(caption.value) }, userEvent: "input.type" });
      },
      onkeydown: (e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault();
        const now = this.now(view, dom);
        if (now) paragraphAfter(view, now.to);
      },
    });
    caption.value = fig.caption ? decodeText(view.state.sliceDoc(fig.caption.open, fig.caption.close).replace(/\s*\n\s*/g, " ")) : "";
    const label = el("input", { class: "cm-figure-label", "aria-label": t("Label for cross-references"), disabled: this.locked, spellcheck: "false", placeholder: t("No label"),
      onchange: () => this.setLabel(view, dom, label.value), onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); label.blur(); } } });
    label.value = fig.label?.id ?? "";
    const width = el("select", { "aria-label": t("Width"), disabled: this.locked || fig.images.length !== 1, onchange: () => this.setWidth(view, dom, width.value) },
      el("option", { value: "" }, "–"), WIDTHS.map(([v, l]) => el("option", { value: v }, l)));
    const w = fig.images[0] && imageWidth(fig.images[0].options);
    if (w && !WIDTHS.some(([v]) => Number(v) === w)) width.append(el("option", { value: String(w) }, `${Math.round(w * 100)} %`));
    width.value = w ? String(w) : "";
    const meta = el("div", { class: "cm-figure-meta", hidden: true },
      fig.env ? el("label", { class: "cm-figure-label-field" }, el("span", {}, t("Label")), label) : null,
      el("label", { class: "cm-figure-label-field" }, el("span", {}, t("Width")), width),
      el("span", { class: "muted cm-figure-path" }, fig.images.map((x) => x.path).join(", ")),
      el("div", { class: "cm-figure-actions" },
        el("button", { type: "button", class: "link", onclick: () => this.code(view, dom) }, t("Edit the code")),
        this.locked ? null : el("button", { type: "button", class: "link danger-text", onclick: () => this.remove(view, dom) }, t("Remove"))));
    const more = el("button", { type: "button", class: "cm-figure-more", title: t("Label, width and file"), "aria-label": t("Label, width and file"), "aria-expanded": "false",
      onclick: () => { meta.hidden = !meta.hidden; more.setAttribute("aria-expanded", String(!meta.hidden)); } },
      el("span", { class: "cm-figure-more-label" }, fig.n && numbersHold(parsed(view.state.doc)) ? t("Figure {n}", { n: fig.n }) : fig.label?.id ?? ""), el("span", { "aria-hidden": "true" }, "⋯"));
    dom.append(el("div", { class: "cm-latex-pictures" }, this.pictures()));
    if (fig.caption) dom.append(caption);
    dom.append(more, meta);
    const tex = fig.caption ? view.state.sliceDoc(fig.caption.open, fig.caption.close) : "";
    caption.addEventListener("dw:fit", () => fit(caption));
    caption.addEventListener("blur", () => { const now = this.now(view, dom); if (now?.caption) dressed(caption, view.state.sliceDoc(now.caption.open, now.caption.close), view, this.ctx); });
    if (fig.caption) dressed(caption, tex, view, this.ctx);
    requestAnimationFrame(() => fit(caption));
    return dom;
  }
  updateDOM(dom, view, before) {
    if (dom.dataset.latexBlock !== "figure" || before?.locked !== this.locked || before?.known !== this.known) return false;
    if (JSON.stringify(before.fig.images.map((i) => [i.path, i.options])) !== JSON.stringify(this.fig.images.map((i) => [i.path, i.options]))) return false;
    if (Boolean(before.fig.caption) !== Boolean(this.fig.caption)) return false;
    const caption = dom.querySelector(".cm-figure-caption");
    if (caption) {
      const tex = view.state.sliceDoc(this.fig.caption.open, this.fig.caption.close);
      follow(caption, tex);
      dressed(caption, tex, view, this.ctx);
    }
    const label = dom.querySelector(".cm-figure-label");
    if (label && label !== document.activeElement) label.value = this.fig.label?.id ?? "";
    dom.querySelector(".cm-figure-more-label").textContent = this.fig.n && numbersHold(parsed(view.state.doc)) ? t("Figure {n}", { n: this.fig.n }) : this.fig.label?.id ?? "";
    return true;
  }
  setLabel(view, dom, value) {
    const now = this.now(view, dom);
    if (!now?.env) return;
    const id = value.trim().replace(/[^\w:.-]+/g, "-").replace(/^-+|-+$/g, "");
    let change = null;
    if (now.label) change = id ? { from: now.label.from, to: now.label.to, insert: `\\label{${id}}` } : { from: now.label.from, to: now.label.to };
    else if (id) {
      const at = now.caption?.to ?? now.env.bodyTo;
      change = { from: at, insert: now.caption ? `\n  \\label{${id}}` : `  \\label{${id}}\n` };
    }
    if (change) view.dispatch({ changes: change, userEvent: "input" });
  }
  setWidth(view, dom, value) {
    const image = this.now(view, dom)?.images[0];
    if (!image) return;
    const width = value ? `width=${value === "1" ? "" : value}\\linewidth` : "";
    const rest = image.options.split(",").map((s) => s.trim()).filter((s) => s && !/^(width|scale)\s*=/.test(s));
    const options = [width, ...rest].filter(Boolean).join(",");
    const range = image.optionsRange;
    view.dispatch({ changes: range ? { from: range.from - 1, to: range.to + 1, insert: options ? `[${options}]` : "" }
      : { from: image.from + "\\includegraphics".length, insert: options ? `[${options}]` : "" }, userEvent: "input" });
  }
  code(view, dom) {
    const now = this.now(view, dom);
    if (!now) return;
    view.dispatch({ effects: showCode.of(now.from), selection: { anchor: now.caption?.close ?? now.images[0]?.to ?? now.from }, scrollIntoView: true });
    view.focus();
  }
  remove(view, dom) {
    const now = this.now(view, dom);
    if (now) removeBlock(view, now);
  }
  ignoreEvent() { return true; }
  get estimatedHeight() { return 260; }
}

// Writing goes on below a block: on the empty line there, or on a new one with a blank line around it.
function paragraphAfter(view, to) {
  const { state } = view;
  const end = state.doc.lineAt(to).to;
  const after = state.sliceDoc(end, end + 200);
  const free = /^\n[ \t]*\n[ \t]*(?=\n|$)/.exec(after);
  if (free || state.readOnly) view.dispatch({ selection: { anchor: Math.min(state.doc.length, free ? end + free[0].length : end + 1) }, scrollIntoView: true });
  else view.dispatch({ changes: { from: end, insert: /^\n[ \t]*(\n|$)/.test(after) ? "\n\n" : "\n\n\n" }, selection: { anchor: end + 2 }, scrollIntoView: true, userEvent: "input" });
  view.focus();
}

function removeBlock(view, block) {
  const doc = view.state.doc;
  const last = doc.lineAt(block.to);
  const next = last.number < doc.lines ? doc.line(last.number + 1) : null;
  const to = next && !next.text.trim() ? Math.min(doc.length, next.to + 1) : Math.min(doc.length, last.to + 1);
  const from = doc.lineAt(block.from).from;
  view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: "delete" });
  view.focus();
}

class TableWidget extends WidgetType {
  constructor(block, locked, ctx) { super(); this.block = block; this.locked = locked; this.ctx = ctx; this.ready = Boolean(temmlReady()); }
  eq(o) { return o.block.source === this.block.source && o.block.n === this.block.n && o.locked === this.locked && o.ready === this.ready; }
  now(view, dom) {
    const at = view.state.doc.lineAt(view.posAtDOM(dom)).from;
    return tablesOf(parsed(view.state.doc)).find((b) => view.state.doc.lineAt(b.from).from === at) ?? null;
  }
  shape() { return `${this.block.table.cols.map((c) => c.align).join()}|${this.block.table.rows.map((r) => `${r.cells.map((c) => c.span).join()}/${r.above.join()}`).join(";")}|${this.block.table.below.join()}`; }
  fill(td, cell, view) {
    td.replaceChildren(cell.tex ? renderText(cell.tex, contextOf(view, this.ctx)) : "\u00a0");
    td.dataset.tex = cell.tex;
  }
  toDOM(view) {
    const { table } = this.block;
    const dom = el("div", { class: "cm-latex-table", "data-latex-block": "table", contenteditable: "false" });
    const body = el("tbody");
    table.rows.forEach((row, r) => {
      const tr = el("tr", { class: `${row.above.length ? "rule-above" : ""}${table.rows[r + 1]?.above.length || (r === table.rows.length - 1 && table.below.length) ? " rule-below" : ""}` });
      let col = 0;
      row.cells.forEach((cell, c) => {
        const td = el("td", { "data-r": r, "data-c": c, tabindex: this.locked ? null : "0" });
        td.style.textAlign = cell.align ?? table.cols[col]?.align ?? "left";
        if (cell.span > 1) td.colSpan = cell.span;
        col += cell.span;
        this.fill(td, cell, view);
        tr.append(td);
      });
      for (; col < table.cols.length; col++) tr.append(el("td", { class: "cm-latex-nocell" }, "\u00a0"));
      body.append(tr);
    });
    const grid = el("table", {}, body);
    const bar = el("div", { class: "cm-latex-table-bar", role: "toolbar", "aria-label": t("Table") });
    if (this.block.caption) {
      const caption = el("input", { class: "cm-latex-table-caption", placeholder: t("Caption"), "aria-label": t("Caption"), disabled: this.locked, autocomplete: "off",
        oninput: () => {
          const now = this.now(view, dom);
          if (now?.caption) view.dispatch({ changes: { from: now.caption.open, to: now.caption.close, insert: encodeText(caption.value) }, userEvent: "input.type" });
        },
        onkeydown: (e) => {
          if (e.key === "Enter") { e.preventDefault(); caption.blur(); }
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); const now = this.now(view, dom); if (now) paragraphAfter(view, now.to); }
        } });
      caption.value = this.captionText(view);
      dom.append(el("div", { class: "cm-latex-table-head" }, el("span", { class: "muted cm-latex-table-n" }, this.number(view)), caption));
      const dress = () => { const c = this.now(view, dom)?.caption ?? this.block.caption; dressed(caption, view.state.sliceDoc(c.open, c.close), view, this.ctx); };
      caption.addEventListener("blur", () => setTimeout(dress, 0));
      dressed(caption, view.state.sliceDoc(this.block.caption.open, this.block.caption.close), view, this.ctx);
    }
    const act = (label, title, run) => el("button", { type: "button", title, onmousedown: (e) => e.preventDefault(), onclick: () => this.structure(view, dom, run) }, label);
    bar.append(...(this.locked ? [] : [
      act(`+ ${t("Row")}`, t("Add a row below"), (text, tb, at) => ({ changes: addRow(text, tb, at.r), then: [at.r + 1, 0] })),
      act(`+ ${t("Column")}`, t("Add a column to the right"), (text, tb, at) => ({ changes: addColumn(text, tb, at.col), then: [at.r, at.c + 1] })),
      act(t("Align"), t("Align the column: left, centered, right"), (text, tb, at) => ({ changes: alignColumn(tb, at.col), then: [at.r, at.c] })),
      act(`− ${t("Row")}`, t("Delete the row"), (text, tb, at) => ({ changes: deleteRow(text, tb, at.r), then: [Math.max(0, at.r - 1), at.c] })),
      act(`− ${t("Column")}`, t("Delete the column"), (text, tb, at) => ({ changes: deleteColumn(text, tb, at.col), then: [at.r, Math.max(0, at.c - 1)] }))]),
      el("button", { type: "button", onclick: () => this.code(view, dom) }, t("Edit the code")),
      ...(this.locked ? [] : [el("button", { type: "button", class: "danger-text", onclick: () => { const now = this.now(view, dom); if (now) removeBlock(view, now); } }, t("Delete table"))]));
    dom.append(el("div", { class: "cm-latex-table-scroll" }, grid), bar);
    dom.widget = this;
    if (!this.locked) {
      grid.addEventListener("mousedown", (e) => {
        const td = e.target.closest("td[data-r]");
        if (!td || td.querySelector("textarea")) return;
        e.preventDefault();
        this.edit(view, dom, td);
      });
      grid.addEventListener("focusin", (e) => { if (e.target.matches("td[data-r]")) this.edit(view, dom, e.target); });
      dom.addEventListener("focusout", (e) => { if (!dom.contains(e.relatedTarget)) setTimeout(() => dom.classList.toggle("active", dom.contains(document.activeElement)), 0); });
    }
    return dom;
  }
  captionText(view) { const c = this.block.caption; return c ? decodeText(view.state.sliceDoc(c.open, c.close).replace(/\s*\n\s*/g, " ")) : ""; }
  number(view) { return this.block.n && numbersHold(parsed(view.state.doc)) ? t("Table {n}", { n: this.block.n }) : t("Table"); }
  // The same rows and columns: only the cells' text changes, so the one being typed in stays.
  updateDOM(dom, view) {
    if (dom.dataset.latexBlock !== "table" || dom.widget?.shape() !== this.shape() || dom.widget.locked !== this.locked) return false;
    if (Boolean(dom.widget.block.caption) !== Boolean(this.block.caption)) return false;
    this.block.table.rows.forEach((row, r) => row.cells.forEach((cell, c) => {
      const td = dom.querySelector(`td[data-r="${r}"][data-c="${c}"]`);
      if (td.querySelector("textarea")) return;
      if (td.dataset.tex !== cell.tex || dom.widget.ready !== this.ready) this.fill(td, cell, view);
    }));
    const caption = dom.querySelector(".cm-latex-table-caption");
    if (caption) {
      const tex = view.state.sliceDoc(this.block.caption.open, this.block.caption.close);
      follow(caption, tex);
      dressed(caption, tex, view, this.ctx);
    }
    const n = dom.querySelector(".cm-latex-table-n");
    if (n) n.textContent = this.number(view);
    dom.widget = this;
    return true;
  }
  edit(view, dom, td) {
    const widget = dom.widget;
    const r = Number(td.dataset.r), c = Number(td.dataset.c);
    const area = el("textarea", { rows: "1", "aria-label": t("Row {r}, column {c}", { r: r + 1, c: c + 1 }), spellcheck: "true" });
    const start = decodeText(td.dataset.tex);
    area.value = start;
    dom.classList.add("active");
    dom.dataset.at = `${r}:${c}`;
    let done = false;
    const fit = () => { area.style.height = "auto"; area.style.height = `${area.scrollHeight}px`; };
    const commit = () => {
      if (done) return;
      done = true;
      area.remove();
      const cell = dom.widget.block.table.rows[r]?.cells[c];
      if (cell) dom.widget.fill(td, cell, view);
      if (area.value !== start) {
        const now = widget.now(view, dom);
        const target = now?.table.rows[r]?.cells[c];
        if (target) view.dispatch({ changes: cellChange(view.state.doc.toString(), target, encodeText(area.value.trim())), userEvent: "input.type" });
      }
    };
    const go = (dr, dc) => {
      const cells = [...dom.querySelectorAll("td[data-r]")];
      const i = cells.indexOf(td);
      const next = dc ? cells[i + dc] : dom.querySelector(`td[data-r="${r + dr}"][data-c="${c}"]`);
      commit();
      if (next) dom.widget.edit(view, dom, next);
      else if (dc > 0 || dr > 0) dom.widget.structure(view, dom, (text, tb, at) => ({ changes: addRow(text, tb, at.r), then: [at.r + 1, dc ? 0 : c] }));
    };
    area.addEventListener("input", fit);
    area.addEventListener("blur", commit);
    area.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Tab") { e.preventDefault(); go(0, e.shiftKey ? -1 : 1); }
      else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); go(1, 0); }
      else if (e.key === "ArrowDown" && area.selectionStart === area.value.length) { e.preventDefault(); if (dom.querySelector(`td[data-r="${r + 1}"]`)) go(1, 0); }
      else if (e.key === "ArrowUp" && area.selectionStart === 0) { e.preventDefault(); if (r > 0) go(-1, 0); }
      else if (e.key === "Escape") {
        e.preventDefault();
        commit();
        const now = widget.now(view, dom);
        if (now) paragraphAfter(view, now.to);
      }
    });
    td.replaceChildren(area);
    fit();
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  }
  structure(view, dom, run) {
    document.activeElement?.closest?.(".cm-latex-table") === dom && document.activeElement.blur();
    const now = this.now(view, dom);
    if (!now) return;
    const [r, c] = (dom.dataset.at ?? "0:0").split(":").map(Number);
    const row = now.table.rows[Math.min(r, now.table.rows.length - 1)];
    const at = { r: Math.min(r, now.table.rows.length - 1), c: Math.min(c, row.cells.length - 1), col: 0 };
    at.col = Math.min(now.table.cols.length - 1, row.cells.slice(0, at.c + 1).reduce((n, x) => n + x.span, 0) - 1);
    const { changes, then } = run(parsed(view.state.doc).text, now.table, at);
    if (!changes) return;
    view.dispatch({ changes, userEvent: "input" });
    onceDrawn(() => {
      for (const node of view.contentDOM.querySelectorAll('[data-latex-block="table"]')) {
        if (Math.abs(view.posAtDOM(node) - now.from) > 2) continue;
        const td = node.querySelector(`td[data-r="${then[0]}"][data-c="${then[1]}"]`) ?? node.querySelector("td[data-r]");
        if (td) node.widget.edit(view, node, td);
        return Boolean(td);
      }
      return false;
    });
  }
  code(view, dom) {
    const now = this.now(view, dom);
    if (!now) return;
    view.dispatch({ effects: showCode.of(now.from), selection: { anchor: now.table.rows[0].from }, scrollIntoView: true });
    view.focus();
  }
  ignoreEvent() { return true; }
  get estimatedHeight() { return 40 + 30 * this.block.table.rows.length; }
}

// -- Which blocks there are ---------------------------------------------------------------
const cached = (fn) => { const cache = new WeakMap(); return (p) => { if (!cache.has(p)) cache.set(p, fn(p)); return cache.get(p); }; };
const within = (p, e) => p.items.filter((i) => i.from >= e.bodyFrom && i.to <= e.bodyTo && i.to > 0);

// Figures: a figure environment holding pictures and nothing else that prints but its caption, or
// \includegraphics on a line of its own.
export const figuresOf = cached((p) => {
  const out = [];
  for (const e of p.envs) {
    if (!e.closed || !FIGURES.test(base(e.name))) continue;
    const items = within(p, e);
    const images = items.filter((i) => i.type === "image");
    if (!images.length || items.some((i) => i.type === "env" && !/^(center|subfigure|minipage)$/.test(i.env.name)) || items.filter((i) => i.type === "caption").length > 1) continue;
    out.push({ from: e.from, to: e.to, env: e, images, n: e.n, caption: items.find((i) => i.type === "caption") ?? null, label: items.find((i) => i.type === "label") ?? null, source: p.text.slice(e.from, e.to) });
  }
  for (const i of p.items) {
    if (i.type !== "image" || out.some((f) => f.from <= i.from && i.to <= f.to) || p.envs.some((e) => e.from < i.from && i.to < e.to && !/^(center|document|frame)$/.test(e.name))) continue;
    out.push({ from: i.from, to: i.to, env: null, images: [i], n: 0, caption: null, label: null, source: p.text.slice(i.from, i.to), alone: true });
  }
  return out.sort((a, b) => a.from - b.from);
});

export const tablesOf = cached((p) => {
  const out = [];
  for (const e of p.envs) {
    if (!e.closed || !TABLE_ENVS.has(base(e.name)) || base(e.name) === "array") continue;
    const table = parseTable(p.text, e);
    if (!table) continue;
    const around = p.envs.find((x) => x.closed && TABLES.test(base(x.name)) && x.from < e.from && e.to < x.to);
    let block = e, caption = null;
    if (around) {
      const items = within(p, around);
      const tables = items.filter((i) => i.type === "env" && TABLE_ENVS.has(base(i.env.name)));
      // Only when nothing but the caption, the label and settings would be hidden.
      let rest = p.text.slice(around.bodyFrom, e.from) + p.text.slice(e.to, around.bodyTo);
      for (const i of items) if (["caption", "label", "setting"].includes(i.type)) rest = rest.replace(p.text.slice(i.from, i.to), "");
      if (tables.length !== 1 || rest.replace(/\\(begin|end)\{center\}/g, "").trim()) continue;
      block = around;
      caption = items.find((i) => i.type === "caption") ?? null;
    }
    out.push({ from: block.from, to: block.to, table, caption, n: around?.n ?? 0, source: p.text.slice(block.from, block.to) });
  }
  return out;
});

const inside = (sel, from, to) => sel.some((r) => (r.from > from && r.from < to) || (r.to > from && r.to < to));
const touches = (sel, from, to) => sel.some((r) => (r.from >= from && r.from <= to) || (r.to >= from && r.to <= to));

export function latexBlocks(ctx) {
  const build = (state, setup, codeAt) => {
    const p = parsed(state.doc);
    const sel = state.selection.ranges;
    const locked = ctx.locked(state);
    const macros = mathMacros(p, ctx.project);
    const out = [];
    const hidden = [];
    let pos = -1;
    // The whole lines a block stands on, or null when there is text beside it.
    const lines = (from, to) => {
      const a = state.doc.lineAt(from), b = state.doc.lineAt(to);
      return !state.sliceDoc(a.from, from).trim() && !state.sliceDoc(to, b.to).trim() ? { from: a.from, to: b.to } : null;
    };
    const blocks = [];
    if (p.hasClass && p.docRange && !setup) blocks.push({ from: 0, to: p.docRange.to, kind: "setup" });
    for (const f of figuresOf(p)) blocks.push({ from: f.from, to: f.to, kind: "figure", fig: f });
    for (const b of tablesOf(p)) blocks.push({ from: b.from, to: b.to, kind: "table", table: b });
    for (const m of p.math) if (m.display && m.from >= p.preambleEnd) blocks.push({ from: m.from, to: m.to, kind: "math", m });
    blocks.sort((a, b) => a.from - b.from || b.to - a.to);
    for (const b of blocks) {
      if (b.from <= pos || (b.kind !== "setup" && b.from < p.preambleEnd)) continue;
      const span = lines(b.from, b.to);
      const code = codeAt !== null && b.from <= codeAt && codeAt <= b.to;
      if (code || (b.kind === "math" ? touches(sel, b.from, b.to) : inside(sel, b.from, b.to))) { pos = b.to; continue; }
      let widget = null;
      if (b.kind === "setup") widget = new SetupCard(p, locked, ctx);
      else if (b.kind === "figure") { if (!span) continue; widget = new FigureWidget(b.fig, locked, ctx); }
      else if (b.kind === "table") { if (!span) continue; widget = new TableWidget(b.table, locked, ctx); }
      else {
        const tex = mathSource(p, b.m);
        if (tex && !temmlReady()) loadTemml();
        widget = new MathBlock(tex, b.m, macros);
      }
      const range = span ?? b;
      if (range.from <= pos) continue;
      out.push(Decoration.replace({ widget, block: Boolean(span) }).range(range.from, range.to));
      hidden.push([range.from, range.to]);
      pos = range.to;
    }
    return { deco: Decoration.set(out), hidden };
  };
  return StateField.define({
    create(state) { return { setup: false, codeAt: null, ...build(state, false, null) }; },
    update(value, tr) {
      let { setup, codeAt } = value;
      if (codeAt !== null && tr.docChanged) codeAt = tr.changes.mapPos(codeAt);
      let refresh = false;
      for (const e of tr.effects) {
        if (e.is(showSetup)) setup = e.value;
        else if (e.is(showCode)) codeAt = e.value;
        else if (e.is(refreshLatex) || e.is(setLibrary)) refresh = true;
      }
      if (codeAt !== null) {
        const p = parsed(tr.state.doc);
        const block = [...figuresOf(p), ...tablesOf(p)].find((b) => b.from <= codeAt && codeAt <= b.to);
        if (!block || !touches(tr.state.selection.ranges, block.from, block.to)) codeAt = null;
      }
      if (!tr.docChanged && !tr.selection && !refresh && !tr.effects.length && setup === value.setup && codeAt === value.codeAt) return value;
      return { setup, codeAt, ...build(tr.state, setup, codeAt) };
    },
    provide: (f) => [EditorView.decorations.from(f, (v) => v.deco), EditorView.atomicRanges.of((view) => view.state.field(f).deco)],
  });
}

// -- Inline: everything within lines -----------------------------------------------------------
class Chip extends WidgetType {
  constructor(text, { title = "", cls = "cm-cite-chip", edit = null, event = null, complete = false } = {}) { super(); Object.assign(this, { text, title, cls, edit, event, complete }); }
  eq(o) { return o.text === this.text && o.title === this.title && o.cls === this.cls && o.edit === this.edit; }
  toDOM(view) {
    const span = el("span", { class: this.cls, title: this.title }, this.text);
    if (this.edit === null && !this.event) return span;
    span.classList.add("cm-latex-click");
    span.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const at = view.posAtDOM(span);
      if (this.event) { span.dispatchEvent(new CustomEvent(this.event, { bubbles: true, detail: { at } })); return; }
      view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, at + this.edit) } });
      view.focus();
      if (this.complete && !view.state.readOnly) startCompletion(view);
    });
    return span;
  }
  ignoreEvent() { return this.edit !== null || Boolean(this.event); }
}
class InlineMath extends WidgetType {
  constructor(tex, macros, key, edit) { super(); this.tex = tex; this.macros = macros; this.key = key; this.edit = edit; }
  eq(o) { return o.tex === this.tex && o.key === this.key; }
  toDOM(view) {
    const span = renderMath(this.tex, false, this.macros);
    span.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(span) + this.edit } });
      view.focus();
    });
    return span;
  }
  ignoreEvent() { return true; }
}
class FileLink extends WidgetType {
  constructor(path, url) { super(); this.path = path; this.url = url; }
  eq(o) { return o.path === this.path && o.url === this.url; }
  toDOM() { return el("a", { class: "cm-latex-include", href: this.url, title: t("Open {path}", { path: this.path }) }, this.path); }
  ignoreEvent() { return true; }
}

const ENV_NAMES = { abstract: "Abstract", quote: "Quote", quotation: "Quote", center: "Centred", flushleft: "Left aligned", flushright: "Right aligned", verbatim: "As typed",
  Verbatim: "As typed", lstlisting: "Code", minted: "Code", theorem: "Theorem", lemma: "Lemma", definition: "Definition", proof: "Proof", proposition: "Proposition",
  corollary: "Corollary", remark: "Remark", example: "Example", frame: "Slide", figure: "Figure", table: "Table", block: "Box", thebibliography: "Bibliography", minipage: "Box", multicols: "Columns", columns: "Columns", column: "Column", letter: "Letter", titlepage: "Title page", tikzpicture: "Drawing" };
const BLOCK_NAMES = { tableofcontents: "Table of contents", listoffigures: "List of figures", listoftables: "List of tables", printbibliography: "Bibliography", bibliography: "Bibliography",
  newpage: "New page", clearpage: "New page", cleardoublepage: "New page", pagebreak: "New page", maketitle: "Title, author and date", appendix: "Appendix starts here" };
const THEOREMS = /^(theorem|lemma|definition|proof|proposition|corollary|remark|example|block)$/;
const envLine = { quote: "cm-latex-quote", quotation: "cm-latex-quote", abstract: "cm-latex-abstract", center: "cm-latex-center", flushright: "cm-latex-right" };

const hide = Decoration.replace({});
const lineDecos = {};
const lineDeco = (cls) => (lineDecos[cls] ??= Decoration.line({ class: cls }));
const markDecos = {};
const markDeco = (cls) => (markDecos[cls] ??= Decoration.mark({ class: cls }));
const STYLE_CLASS = { strong: "cm-md-strong", em: "cm-md-em", underline: "cm-latex-underline", code: "cm-latex-code", strike: "cm-md-strike", smallcaps: "cm-latex-smallcaps", sup: "cm-latex-sup", sub: "cm-latex-sub", mark: "cm-latex-mark", sans: "cm-latex-sans" };
const LISTS = { 1: "•", 2: "–", 3: "∗", 4: "·" };
const itemMark = (item) => {
  if (item.list !== "enumerate") return LISTS[item.same] ?? "•";
  const n = item.n;
  if (item.same === 2) return `(${String.fromCharCode(96 + ((n - 1) % 26) + 1)})`;
  if (item.same === 3) return `${["", "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"][n] ?? n}.`;
  return `${n}.`;
};

function buildInline(view, ctx, blocks) {
  const { state } = view;
  const p = parsed(state.doc);
  const sel = state.selection.ranges;
  const covered = state.field(blocks).hidden;
  const isCovered = (from) => covered.some(([a, b]) => a <= from && from < b);
  const macros = mathMacros(p, ctx.project);
  const macroKey = JSON.stringify(macros);
  const out = [];
  const top = p.headings.reduce((min, h) => Math.min(min, h.level), 9);
  const replace = (from, to, widget = null) => { if (to > from) out.push((widget ? Decoration.replace({ widget }) : hide).range(from, to)); };
  const bodyStart = p.hasClass ? p.preambleEnd : 0;

  let noteNo = 0;
  const numbers = new Map();
  for (const i of p.items) if (i.type === "note" && !i.thanks) numbers.set(i, ++noteNo);

  for (const { from: vf, to: vt } of view.visibleRanges) {
    // Lines: indents of the code go, and environments give their lines a look.
    for (let pos = vf; pos <= vt;) {
      const line = state.doc.lineAt(pos);
      pos = line.to + 1;
      if (line.from < bodyStart || line.from > p.bodyEnd || isCovered(line.from)) continue;
      const envs = envsAt(p, line.from + (/^\s*/.exec(line.text)[0].length));
      const code = envs.find((e) => e.verbatim);
      if (code) { out.push(lineDeco("cm-md-code").range(line.from)); continue; }
      if (envs.some((e) => TABLE_ENVS.has(base(e.name)) || e.name === "tikzpicture")) { out.push(lineDeco("cm-md-code").range(line.from)); continue; }
      const depth = envs.filter((e) => LIST_ENVS.has(base(e.name))).length;
      if (depth) out.push(lineDeco(`cm-latex-li cm-latex-li-${Math.min(depth, 4)}`).range(line.from));
      for (const e of envs) {
        const cls = envLine[base(e.name)] ?? (p.theorems.has(e.name) || THEOREMS.test(e.name) ? "cm-latex-theorem" : null);
        if (cls) out.push(lineDeco(cls).range(line.from));
      }
      // Between paragraphs a blank line is a gap, not a line's worth of nothing.
      if (!line.text.trim() && !mathAt(p, line.from)) out.push(lineDeco("cm-latex-blank").range(line.from));
      const lead = /^[ \t]+/.exec(line.text);
      if (lead && line.text.trim() && !mathAt(p, line.from)) replace(line.from, line.from + lead[0].length);
    }
    // Everything an item covers can reach far back (environments), so start from the first item.
    for (const item of p.items) {
      if (item.from > vt) break;
      if (item.from < bodyStart || item.from >= p.bodyEnd || item.to < vf || isCovered(item.from)) continue;
      const seen = item.from >= vf - 2000;
      const open = touches(sel, item.from, item.to);
      const strict = inside(sel, item.from, item.to);
      switch (item.type) {
        case "heading": {
          if (!seen) break;
          const level = Math.min(6, item.heading.level - top + 1);
          out.push(lineDeco(`cm-latex-heading cm-h${level}`).range(state.doc.lineAt(item.from).from));
          if (!open) { replace(item.from, item.open); replace(item.close, item.to); }
          break;
        }
        case "style": {
          if (!seen) break;
          const cls = STYLE_CLASS[item.style];
          if (cls && item.close > item.open) out.push(markDeco(cls).range(item.open, item.close));
          if (!open) {
            const quoted = item.style === "quoted";
            replace(item.from, item.open, quoted ? new Chip("“", { cls: "" }) : null);
            replace(item.close, item.to, quoted ? new Chip("”", { cls: "" }) : null);
          }
          break;
        }
        case "char":
          if (seen && !strict) replace(item.from, item.to, item.char ? new Chip(item.char, { cls: "cm-latex-char" }) : null);
          break;
        case "break":
          if (seen && !strict) replace(item.from, item.to, new Chip("↵", { cls: "cm-latex-setting", title: t("New line") }));
          break;
        case "item":
          if (!seen) break;
          if (!state.sliceDoc(state.doc.lineAt(item.from).from, item.from).trim()) out.push(lineDeco("cm-latex-item").range(state.doc.lineAt(item.from).from));
          if (strict) break;
          if (item.label) { replace(item.from, item.label.from); out.push(markDeco("cm-md-strong").range(item.label.from, Math.max(item.label.from + 1, item.label.to))); replace(item.label.to, item.to, new Chip(" ", { cls: "" })); }
          else replace(item.from, item.to, new Chip(itemMark(item), { cls: `cm-latex-bullet${item.list === "enumerate" ? " numbered" : ""}` }));
          break;
        case "math":
          if (!seen || item.display || open) break;
          if (!temmlReady()) { loadTemml(); break; }
          if (p.text.slice(item.bodyFrom, item.bodyTo).trim()) replace(item.from, item.to, new InlineMath(mathSource(p, item), macros, macroKey, item.bodyTo - item.from));
          break;
        case "label":
          if (seen && !open && state.doc.lineAt(item.from).text.trim().length === item.to - item.from) out.push(lineDeco("cm-latex-envline").range(state.doc.lineAt(item.from).from));
          if (seen && !open) replace(item.from, item.to, new Chip(item.id, { cls: "cm-latex-label", title: t("Label: \\ref{{name}} refers to this place", { name: item.id }), edit: "\\label{".length }));
          break;
        case "ref": case "cite": {
          if (!seen || open || !item.ids.length) break;
          const r = item.type === "ref" ? refText(p, item) : citeText(state, item);
          // Unknown only once the other files have been read.
          const missing = r.missing && (ctx.project?.known || !ctx.project);
          replace(item.from, item.to, new Chip(r.text, { title: r.title, cls: `cm-cite-chip${missing ? " cm-cite-unknown" : ""}`, edit: item.ids[item.ids.length - 1].to - item.from, complete: missing }));
          break;
        }
        case "note":
          if (seen && !strict) replace(item.from, item.to, new Chip(item.thanks ? "*" : String(numbers.get(item)), { cls: "cm-note-chip cm-latex-note", title: plainText(p.text.slice(item.open, item.close)).slice(0, 160), event: "dw:latex-note" }));
          break;
        case "link":
          if (!seen) break;
          if (item.close > item.open) out.push(markDeco("cm-md-link").range(item.open, item.close));
          if (!open) { replace(item.from, item.open); replace(item.close, item.to); }
          break;
        case "image":
          if (seen && !open) replace(item.from, item.to, new Chip(item.path, { cls: "cm-latex-file", edit: item.pathRange.to - item.from }));
          break;
        case "caption": case "titlepart":
          if (!seen) break;
          if (!open) { replace(item.from, item.open, new Chip(item.type === "caption" ? `${t("Caption")}: ` : "", { cls: "cm-latex-tag" })); replace(item.close, item.to); }
          break;
        case "include":
          if (seen && !open) replace(item.from, item.to, new FileLink(/\.tex$/i.test(item.path) ? item.path : `${item.path}.tex`, ctx.docUrl(/\.\w+$/.test(item.path) ? item.path : `${item.path}.tex`)));
          break;
        case "block":
          // \maketitle right at the start prints what the title block above shows.
          if (seen && !strict && item.cmd === "maketitle" && p.hasClass && !p.text.slice(p.preambleEnd, item.from).trim()) {
            const line = state.doc.lineAt(item.from);
            if (line.text.trim().length === item.to - item.from) out.push(lineDeco("cm-latex-thin").range(line.from));
            replace(item.from, item.to, new Chip("", { cls: "cm-latex-tag", title: "\\maketitle", edit: 1 }));
          } else if (seen && !strict) replace(item.from, item.to, new Chip(t(BLOCK_NAMES[item.cmd] ?? item.cmd), { cls: `cm-latex-block${/page$|pagebreak/.test(item.cmd) ? " cm-latex-page" : ""}`, title: `\\${item.cmd}`, edit: 1 }));
          break;
        case "setting":
          if (seen && !open && state.doc.lineAt(item.from).text.trim().length === item.to - item.from) out.push(lineDeco("cm-latex-envline").range(state.doc.lineAt(item.from).from));
          if (seen && !open) replace(item.from, item.to, new Chip(item.cmd, { cls: "cm-latex-setting", title: p.text.slice(item.from, item.to), edit: 1 }));
          break;
        case "env": {
          const e = item.env;
          if (!e.closed) break;
          const name = base(e.name);
          const list = LIST_ENVS.has(name);
          const first = e.args?.[0];
          const extra = first && !/^(figure|table|minipage|multicols|tabular)/.test(name) && !e.verbatim ? plainText(p.text.slice(first.from, first.to)) : name === "frame" && !first ? plainText(/^\s*\{((?:[^{}]|\{[^{}]*\})*)\}/.exec(p.text.slice(e.bodyFrom, e.bodyFrom + 300))?.[1] ?? "") : "";
          const quote = /^(quote|quotation)$/.test(name);
          const theorem = p.theorems.has(e.name) || THEOREMS.test(e.name);
          const label = list || quote ? "" : `${t(p.theorems.get(e.name) ?? ENV_NAMES[name] ?? name)}${extra ? `: ${extra}` : ""}`;
          let headTo = e.bodyFrom;
          if (first && first.to + 1 > headTo) headTo = first.to + 1;
          if (e.from >= vf - 2000 && !touches(sel, e.from, headTo)) {
            const line = state.doc.lineAt(e.from);
            const alone = !state.sliceDoc(line.from, e.from).trim() && !state.sliceDoc(headTo, line.to).trim() && headTo <= line.to;
            if (alone) out.push(lineDeco(list || quote ? "cm-latex-thin" : "cm-latex-envline").range(line.from));
            if (alone && (theorem || name === "abstract")) out.push(lineDeco(theorem ? "cm-latex-theorem cm-latex-named" : "cm-latex-center cm-latex-named").range(line.from));
            if (headTo <= line.to) replace(e.from, headTo, new Chip(label || (alone ? "" : "▸"), { cls: "cm-latex-tag", title: `\\begin{${e.name}}`, edit: 7 }));
          }
          if (e.bodyTo <= vt && e.bodyTo >= vf && !touches(sel, e.bodyTo, e.to)) {
            const line = state.doc.lineAt(e.bodyTo);
            if (!state.sliceDoc(line.from, e.bodyTo).trim() && !state.sliceDoc(e.to, line.to).trim()) out.push(lineDeco(theorem ? "cm-latex-thin cm-latex-theorem" : "cm-latex-thin").range(line.from));
            replace(e.bodyTo, e.to, new Chip("", { cls: "cm-latex-tag", title: `\\end{${e.name}}`, edit: 5 }));
          }
          break;
        }
        default:
      }
    }
    if (p.endDocument && p.endDocument.from >= vf && p.endDocument.from <= vt && !touches(sel, p.endDocument.from, p.endDocument.to)) {
      out.push(lineDeco("cm-latex-envline").range(state.doc.lineAt(p.endDocument.from).from));
      replace(p.endDocument.from, p.endDocument.to, new Chip(t("End of the document"), { cls: "cm-latex-tag", edit: 5 }));
    }
  }
  return Decoration.set(out, true);
}

export function latexVisual(ctx) {
  const blocks = latexBlocks(ctx);
  const inline = ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.decorations = buildInline(view, ctx, blocks);
      if (!temmlReady()) loadTemml().then(() => { if (!this.gone) view.dispatch({ effects: refreshLatex.of(null) }); });
    }
    update(update) {
      if (update.docChanged || update.viewportChanged || update.selectionSet || update.transactions.some((tr) => tr.effects.length)) {
        this.decorations = buildInline(update.view, ctx, blocks);
      }
    }
    destroy() { this.gone = true; }
  }, {
    decorations: (v) => v.decorations,
    provide: (plugin) => EditorView.atomicRanges.of((view) => {
      const deco = view.plugin(plugin)?.decorations;
      return deco ? deco.update({ filter: (_f, _t, d) => d.spec.widget !== undefined || d === hide }) : Decoration.none;
    }),
  });
  // The setup code closes with a button of its own.
  const close = showTooltip.compute([blocks, "selection", "doc"], (state) => {
    if (!state.field(blocks).setup || !parsed(state.doc).hasClass) return null;
    return { pos: 0, above: false, strictSide: true, create: (view) => ({ dom: el("div", { class: "cm-latex-setup-close" },
      el("button", { type: "button", onclick: () => {
        const p = parsed(view.state.doc);
        const line = view.state.doc.lineAt(p.preambleEnd);
        const at = Math.min(view.state.doc.length, line.to + 1);
        view.dispatch({ effects: showSetup.of(false), selection: { anchor: at }, scrollIntoView: true });
        view.focus();
      } }, t("Hide the setup code"))) }) };
  });
  // What stands after \\end{document} isn't printed: the cursor stays before it.
  const stay = EditorState.transactionFilter.of((tr) => {
    if (!tr.selection && !tr.docChanged) return tr;
    const { main, ranges } = tr.newSelection;
    if (ranges.length > 1 || !main.empty || tr.annotation(Transaction.remote)) return tr;
    const p = parsed(tr.newDoc);
    if (!p.endDocument || main.head < p.endDocument.from || p.endDocument.from <= p.preambleEnd) return tr;
    if (main.head <= p.endDocument.to && !tr.selection) return tr;
    return [tr, { selection: { anchor: Math.max(p.preambleEnd, p.endDocument.from - 1) }, sequential: true }];
  });
  return [blocks, inline, close, stay, EditorView.editorAttributes.of({ class: "cm-latex-visual" })];
}

// -- In both views ---------------------------------------------------------------------------------
// While the cursor is in math, how it prints shows below it.
export function mathPreview(ctx) {
  const tip = (state) => {
    const range = state.selection.main;
    if (!range.empty || state.readOnly) return null;
    const p = parsed(state.doc);
    const m = mathAt(p, range.head);
    if (!m || range.head < m.bodyFrom || range.head > m.bodyTo) return null;
    const tex = mathSource(p, m);
    if (!tex) return null;
    const macros = mathMacros(p, ctx.project);
    return { pos: m.from, end: m.to, above: true, key: tex, create: () => {
      const dom = el("div", { class: "cm-latex-mathtip", "aria-hidden": "true" });
      const draw = (source) => {
        const node = renderMath(source, m.display, macros);
        if (node.classList.contains("cm-cite-unknown")) { dom.classList.add("unfinished"); return; } // half typed: keep the last good one
        dom.classList.remove("unfinished");
        dom.replaceChildren(node);
      };
      loadTemml().then((temml) => { if (temml) draw(tex); });
      dom.draw = draw;
      return { dom, update: (u) => {
        if (!u.docChanged || !temmlReady()) return;
        const now = mathAt(parsed(u.state.doc), u.state.selection.main.head);
        if (now) draw(mathSource(parsed(u.state.doc), now));
      } };
    } };
  };
  const field = StateField.define({
    create: tip,
    update(value, tr) {
      if (!tr.docChanged && !tr.selection) return value;
      const next = tip(tr.state);
      // The same formula: the same tooltip, redrawn, so it doesn't flicker while typing.
      if (value && next && tr.changes.mapPos(value.pos) === next.pos) return { ...next, create: value.create };
      return next;
    },
    provide: (f) => showTooltip.from(f),
  });
  return field;
}

// An empty document offers ways to start (latex-tools.js).
export function emptyStart(content) {
  class Start extends WidgetType {
    eq() { return true; }
    toDOM(view) {
      const dom = el("div", { contenteditable: "false" });
      requestAnimationFrame(() => { const node = content(); if (node) dom.append(node); view.requestMeasure(); });
      return dom;
    }
    ignoreEvent() { return true; }
  }
  const deco = Decoration.set([Decoration.widget({ widget: new Start(), side: 1, block: true }).range(0)]);
  return EditorView.decorations.compute(["doc"], (state) => (state.doc.length ? Decoration.none : deco));
}

// Commands and names aren't words: browsers' spell checkers skip them.
export const quietNames = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(u) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view) {
    const p = parsed(view.state.doc);
    const quiet = Decoration.mark({ attributes: { spellcheck: "false" } });
    const out = [];
    for (const { from, to } of view.visibleRanges) {
      const text = view.state.sliceDoc(from, to);
      for (const m of text.matchAll(/\\[a-zA-Z@]+/g)) out.push(quiet.range(from + m.index, from + m.index + m[0].length));
      for (const [a, b] of p.names) if (b > from && a < to && b > a) out.push(quiet.range(Math.max(a, from), Math.min(b, to)));
      for (const m of p.math) if (m.to > from && m.from < to) out.push(quiet.range(Math.max(m.from, from), Math.min(m.to, to)));
    }
    return Decoration.set(out, true);
  }
}, { decorations: (v) => v.decorations });
