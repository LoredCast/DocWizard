// Editing commands for LaTeX (ARCHITECTURE.md §6.3): styles, headings and lists that toggle, Enter in
// lists and after \begin, packages added when something needs them, and the keymap. Each one works
// on the parse of the text (latex-parse.js) and changes ordinary LaTeX.
import { EditorSelection, EditorView, Prec, keymap } from "codemirror";
import { LIST_ENVS, STYLE_CMDS, envsAt, inMath, isNameAt, parsed } from "./latex-parse.js";
import { hasPackage } from "./latex-data.js";

const base = (name) => name.replace(/\*$/, "");

// The change that loads *names* in this document's preamble; null when they're loaded already or
// the preamble is in another file.
export function packageChange(state, names, options = "") {
  const p = parsed(state.doc);
  if (!p.hasClass) return null;
  const missing = names.filter((n) => n && !hasPackage(p, n));
  if (!missing.length || p.packageEnd < 0) return null;
  // cleveref and hyperref want to come last; everything else goes after the last package too, but
  // before hyperref if that is the last one.
  let at = p.packageEnd;
  const line = state.doc.lineAt(at);
  const late = /\\usepackage(\[[^\]]*\])?\{(hyperref|cleveref)\}/.test(line.text) && !missing.some((n) => /^(hyperref|cleveref)$/.test(n));
  const text = missing.map((n) => `\\usepackage${options ? `[${options}]` : ""}{${n}}`).join("\n");
  if (late) return { from: line.from, insert: `${text}\n` };
  at = line.to;
  return { from: at, insert: `\n${text}` };
}

// Loads packages; *elsewhere(names)* hears about the ones the root file should load instead.
export function ensurePackages(view, names, { options = "", project = null, elsewhere = null } = {}) {
  const change = packageChange(view.state, names, options);
  if (change) {
    view.dispatch({ changes: change, userEvent: "input.package" });
    return change.insert.length;
  }
  const own = parsed(view.state.doc);
  if (!own.hasClass && project?.root) {
    const missing = names.filter((n) => n && !hasPackage(project.root.parsed, n));
    if (missing.length) elsewhere?.(missing, project.root.path);
  }
  return 0;
}

// -- Styles -----------------------------------------------------------------
function styleAt(p, style, from, to) {
  return p.items.filter((i) => i.type === "style" && i.style === style && !i.verb
    && ((i.open <= from && to <= i.close) || (from <= i.from && i.to <= to && from + 2 >= i.from && to - 2 <= i.to))).pop() ?? null;
}

// Bold, italic, …: on the selection, off when it is on already; without one, for what is typed next.
export function toggleStyle(cmd) {
  const style = STYLE_CMDS[cmd];
  return (view) => {
    const { state } = view;
    if (state.readOnly) return false;
    const p = parsed(state.doc);
    const range = state.selection.main;
    const on = styleAt(p, style, range.from, range.to);
    if (on) {
      if (range.empty && on.open === on.close) {
        view.dispatch({ changes: { from: on.from, to: on.to }, userEvent: "delete" });
        return true;
      }
      if (range.empty && range.head === on.close) { // typing goes on after it, unstyled
        view.dispatch({ selection: { anchor: on.to } });
        return true;
      }
      const shift = on.open - on.from;
      view.dispatch({ changes: [{ from: on.from, to: on.open }, { from: on.close, to: on.to }],
                      selection: EditorSelection.range(Math.max(on.from, range.from - shift), Math.max(on.from, Math.min(range.to, on.close) - shift)),
                      userEvent: "input" });
      return true;
    }
    const name = !inMath(p, range.from) ? cmd : { strong: "mathbf", em: "mathit", code: "mathtt" }[style] ?? cmd;
    if (range.empty) {
      const word = state.wordAt(range.head);
      const inside = word && word.from < range.head && range.head < word.to ? word : null;
      const { from, to } = inside ?? range;
      const text = state.sliceDoc(from, to);
      const open = `\\${name}{`;
      view.dispatch({ changes: { from, to, insert: `${open}${text}}` },
                      selection: { anchor: from + open.length + (range.head - from) }, userEvent: "input" });
      return true;
    }
    // Each paragraph and list item on its own: a style can't span them.
    const changes = [];
    let start = null, first = null, last = null;
    const text = state.sliceDoc(range.from, range.to);
    const pieces = [];
    const re = /\n[ \t]*\n|\\item(?:\[[^\]]*\])?[ \t]*|\\(?:begin|end)\{[^{}]*\}(?:\[[^\]]*\])?|\\\\/g;
    let at = 0;
    for (const m of text.matchAll(re)) { pieces.push([at, m.index]); at = m.index + m[0].length; }
    pieces.push([at, text.length]);
    for (const [a, b] of pieces) {
      const piece = text.slice(a, b);
      if (!piece.trim()) continue;
      start = range.from + a + piece.length - piece.trimStart().length;
      const end = range.from + b - (piece.length - piece.trimEnd().length);
      changes.push({ from: start, insert: `\\${name}{` }, { from: end, insert: "}" });
      first ??= start;
      last = end;
    }
    if (!changes.length) return false;
    const open = name.length + 2;
    const n = changes.length / 2;
    view.dispatch({ changes, selection: EditorSelection.range(first + open, last + open * n + (n - 1)), userEvent: "input" });
    return true;
  };
}

// -- Headings -----------------------------------------------------------------
// The heading on the line at *pos*, from the parse.
export function headingAt(state, pos) {
  const line = state.doc.lineAt(pos);
  return parsed(state.doc).headings.find((h) => h.from >= line.from && h.from <= line.to) ?? null;
}

// The line's heading becomes *cmd* ("section", …), or plain text for "".
export function setHeading(cmd) {
  return (view) => {
    const { state } = view;
    if (state.readOnly) return false;
    const { head } = state.selection.main;
    const h = headingAt(state, head);
    if (h) {
      const title = state.sliceDoc(h.titleFrom, h.titleTo);
      if (!cmd) {
        // The label goes with the heading.
        const rest = /^\s*\\label\{[^{}]*\}/.exec(state.sliceDoc(h.to, h.to + 200));
        view.dispatch({ changes: { from: h.from, to: h.to + (rest && !rest[0].includes("\n") ? rest[0].length : 0), insert: title },
                        selection: { anchor: h.from + title.length }, userEvent: "input" });
      } else {
        view.dispatch({ changes: { from: h.from + 1, to: h.from + 1 + h.cmd.length, insert: cmd }, userEvent: "input" });
      }
      return true;
    }
    if (!cmd) return true;
    const line = state.doc.lineAt(head);
    const text = line.text.trim();
    const open = `\\${cmd}{`;
    if (!text) {
      view.dispatch({ changes: { from: line.from, to: line.to, insert: `${open}}` }, selection: { anchor: line.from + open.length }, userEvent: "input" });
    } else {
      view.dispatch({ changes: { from: line.from, to: line.to, insert: `${open}${text}}` },
                      selection: { anchor: line.from + open.length + text.length }, userEvent: "input" });
    }
    return true;
  };
}

// -- Lists and blocks ---------------------------------------------------------------
const indentOf = (text) => /^[ \t]*/.exec(text)[0];

// Lines from *a* to *b* without the environment around them.
function unwrapEnv(state, env, { items = false } = {}) {
  const changes = [];
  const drop = (from, to) => {
    const line = state.doc.lineAt(from);
    const alone = !state.sliceDoc(line.from, from).trim() && !state.sliceDoc(to, line.to).trim();
    changes.push(alone ? { from: line.from, to: Math.min(state.doc.length, line.to + 1) } : { from, to });
  };
  drop(env.from, env.bodyFrom);
  if (items) {
    const p = parsed(state.doc);
    for (const i of p.items) {
      if (i.type !== "item" || i.from < env.bodyFrom || i.from >= env.bodyTo) continue;
      if (envsAt(p, i.from)[0] !== env) continue;
      const line = state.doc.lineAt(i.from);
      const start = !state.sliceDoc(line.from, i.from).trim() ? line.from : i.from;
      // Each item becomes a paragraph.
      const before = line.number > 1 && start === line.from && i !== p.items.find((x) => x.type === "item" && x.from >= env.bodyFrom) ? "\n" : "";
      changes.push({ from: start, to: i.to, insert: before });
    }
  }
  if (!items) { // the block's own indent goes too
    for (let n = state.doc.lineAt(env.bodyFrom).number + 1; n < state.doc.lineAt(env.bodyTo).number; n++) {
      const line = state.doc.line(n);
      const extra = Math.min(2, indentOf(line.text).length);
      if (extra) changes.push({ from: line.from, to: line.from + extra });
    }
  }
  drop(env.bodyTo, env.to);
  return changes;
}

// Wraps the selected lines in \begin{name}…\end{name}; *item* starts each line's text.
function wrapLines(view, name, { item = false } = {}) {
  const { state } = view;
  const range = state.selection.main;
  const first = state.doc.lineAt(range.from);
  const last = state.doc.lineAt(range.to > range.from && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to);
  const indent = indentOf(first.text);
  const lines = [];
  for (let n = first.number; n <= last.number; n++) lines.push(state.doc.line(n).text);
  const body = lines.filter((l) => !item || l.trim()).map((l) => `${indent}  ${item ? `\\item ${l.trim().replace(/^[-*•]\s+|^\d+[.)]\s+/, "")}` : l.trim()}`);
  if (!body.length) body.push(`${indent}  ${item ? "\\item " : ""}`);
  const insert = `${indent}\\begin{${name}}\n${body.join("\n")}\n${indent}\\end{${name}}`;
  const anchor = first.from + insert.length - `\n${indent}\\end{${name}}`.length;
  view.dispatch({ changes: { from: first.from, to: last.to, insert }, selection: { anchor }, scrollIntoView: true, userEvent: "input" });
}

export function toggleList(name) {
  return (view) => {
    const { state } = view;
    if (state.readOnly) return false;
    const env = envsAt(parsed(state.doc), state.selection.main.head).find((e) => LIST_ENVS.has(base(e.name)));
    if (!env) wrapLines(view, name, { item: true });
    else if (env.name === name) view.dispatch({ changes: unwrapEnv(state, env, { items: true }), userEvent: "input" });
    else {
      view.dispatch({ changes: [{ from: env.from + 7, to: env.from + 7 + env.name.length, insert: name },
                                { from: env.bodyTo + 5, to: env.bodyTo + 5 + env.name.length, insert: name }], userEvent: "input" });
    }
    return true;
  };
}

export function toggleEnv(name) {
  return (view) => {
    const { state } = view;
    if (state.readOnly) return false;
    const env = envsAt(parsed(state.doc), state.selection.main.head).find((e) => e.name === name);
    if (env) view.dispatch({ changes: unwrapEnv(state, env), userEvent: "input" });
    else wrapLines(view, name);
    return true;
  };
}

// -- Enter, Tab and Backspace ---------------------------------------------------------
// In a list, Enter starts the next item; on an empty item it leaves the list. After \begin{name}
// without its \end, Enter adds it.
export function smartEnter(view) {
  const { state } = view;
  const range = state.selection.main;
  if (state.readOnly || !range.empty) return false;
  const line = state.doc.lineAt(range.head);
  const before = line.text.slice(0, range.head - line.from);
  const after = line.text.slice(range.head - line.from);
  const p = parsed(state.doc);
  const begin = /^(\s*)\\begin\{([^{}]+)\}(?:\[[^\]]*\]|\{[^{}]*\})*\s*$/.exec(before);
  if (begin && !after.trim() && p.problems.some((x) => x.code === "open-env" && x.name === begin[2])
      && !p.envs.some((e) => e.closed && e.from === line.from + begin[1].length)) {
    const item = LIST_ENVS.has(base(begin[2])) ? "\\item " : "";
    const body = `\n${begin[1]}  ${item}`;
    view.dispatch({ changes: { from: range.head, insert: `${body}\n${begin[1]}\\end{${begin[2]}}` },
                    selection: { anchor: range.head + body.length }, scrollIntoView: true, userEvent: "input" });
    return true;
  }
  const env = envsAt(p, range.head)[0];
  if (!env || !LIST_ENVS.has(base(env.name)) || inMath(p, range.head)) return false;
  const item = p.items.filter((i) => i.type === "item" && i.from < range.head && i.from >= env.bodyFrom).pop();
  if (!item || range.head < item.to) return false;
  if (item.from >= line.from && !line.text.slice(item.to - line.from).trim()) {
    // An empty item: out of the list, or out of the inner one.
    const outer = envsAt(p, range.head)[1];
    const nested = outer && LIST_ENVS.has(base(outer.name));
    const end = state.doc.lineAt(env.to);
    const rest = state.sliceDoc(line.to, env.bodyTo).trim();
    if (rest) return false; // in the middle: a plain new line
    const indent = indentOf(state.doc.lineAt(env.from).text);
    const only = !p.items.some((i) => i.type === "item" && i !== item && i.from >= env.bodyFrom && i.from < env.bodyTo);
    if (only) {
      const start = state.doc.lineAt(env.from);
      const insert = nested ? `${indent}\\item ` : indent;
      view.dispatch({ changes: { from: start.from, to: end.to, insert }, selection: { anchor: start.from + insert.length }, userEvent: "delete" });
      return true;
    }
    const insert = `${state.sliceDoc(env.bodyTo, env.to)}\n${nested ? `${indent}\\item ` : indent}`;
    const from = line.from;
    const lead = indentOf(end.text);
    view.dispatch({ changes: { from, to: env.to, insert: lead + insert }, selection: { anchor: from + lead.length + insert.length },
                    scrollIntoView: true, userEvent: "input" });
    return true;
  }
  const lead = indentOf(state.doc.lineAt(item.from).text);
  const text = `\n${lead}\\item${base(env.name) === "description" ? "[] " : " "}`;
  const anchor = range.head + text.length - (base(env.name) === "description" ? 2 : 0);
  const skip = /^[ \t]*/.exec(after)[0].length;
  view.dispatch({ changes: { from: range.head, to: range.head + skip, insert: text }, selection: { anchor }, scrollIntoView: true, userEvent: "input" });
  return true;
}

// Tab at the start of an item makes it an inner list; Shift+Tab isn't needed: Enter on an empty item leaves it.
export function indentItem(view) {
  const { state } = view;
  const range = state.selection.main;
  if (state.readOnly || !range.empty) return false;
  const p = parsed(state.doc);
  const env = envsAt(p, range.head)[0];
  if (!env || !LIST_ENVS.has(base(env.name)) || env.depth > 3) return false;
  const item = p.items.find((i) => i.type === "item" && i.from < range.head && i.to === range.head);
  if (!item) return false;
  const line = state.doc.lineAt(item.from);
  if (state.sliceDoc(line.from, item.from).trim()) return false;
  if (!p.items.some((i) => i.type === "item" && i.from >= env.bodyFrom && i.from < item.from && envsAt(p, i.from)[0] === env)) return false;
  const lead = indentOf(line.text);
  const body = `${lead}\\begin{${env.name}}\n${lead}  \\item `;
  view.dispatch({ changes: { from: line.from, to: line.to, insert: `${body}${line.text.slice(item.to - line.from)}\n${lead}\\end{${env.name}}` },
                  selection: { anchor: line.from + body.length }, scrollIntoView: true, userEvent: "input" });
  return true;
}

// Backspace right after "\item " takes the whole marker, not its last letter.
export function deleteItemMark(view) {
  const { state } = view;
  const range = state.selection.main;
  if (state.readOnly || !range.empty) return false;
  const p = parsed(state.doc);
  const item = p.items.find((i) => i.type === "item" && i.to === range.head);
  if (!item) return false;
  const line = state.doc.lineAt(item.from);
  if (state.sliceDoc(line.from, item.from).trim() || line.number === 1) return false;
  const previous = state.doc.line(line.number - 1);
  if (/\\begin\{[^{}]*\}[^\n]*$/.test(previous.text)) { // the first item
    const env = envsAt(p, range.head)[0];
    const only = env && !p.items.some((i) => i.type === "item" && i !== item && i.from >= env.bodyFrom && i.from < env.bodyTo);
    if (!only) return false;
    view.dispatch({ changes: unwrapEnv(state, env, { items: true }), userEvent: "delete" });
    return true;
  }
  const rest = line.text.slice(item.to - line.from);
  view.dispatch({ changes: { from: previous.to, to: item.to, insert: rest.trim() && previous.text.trim() ? " " : "" }, userEvent: "delete" });
  return true;
}

// -- Text that means something else to LaTeX ----------------------------------------------
// In the visual view, %, &, # and _ typed into running text are meant as they look: they go in
// escaped. In math, tables, names, comments and the preamble they stay what LaTeX takes them for.
export function escapedInput(state, pos, char) {
  if (!"%&#_".includes(char)) return null;
  if (state.sliceDoc(pos - 1, pos) === "\\") return null;
  const p = parsed(state.doc);
  if (inMath(p, pos) || isNameAt(p, pos)) return null;
  const envs = envsAt(p, pos);
  if (char === "&" && envs.some((e) => /^(tabular|tabularx|tabulary|longtable|array|align|matrix)/.test(e.name))) return null;
  if (envs.some((e) => e.verbatim || /^tikzpicture$/.test(e.name))) return null;
  // Inside a command being typed, such as \ref{fig_ or \foo_.
  const line = state.doc.lineAt(pos);
  if (/\\[a-zA-Z@]*$|\\(ref|label|cite\w*|url|href|input|include|includegraphics|begin|end)\*?(\[[^\]]*\])?\{[^{}]*$/.test(line.text.slice(0, pos - line.from))) return null;
  return `\\${char}`;
}
export const escapeTyped = EditorView.inputHandler.of((view, from, to, text) => {
  if (text.length !== 1 || view.state.readOnly || view.composing) return false;
  const insert = escapedInput(view.state, from, text);
  if (!insert) return false;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input.type", scrollIntoView: true });
  return true;
});

// What the toolbar shows as pressed.
export function activeLatex(state) {
  const p = parsed(state.doc);
  const { from, to, head } = state.selection.main;
  const on = (style) => Boolean(styleAt(p, style, from, to));
  const envs = envsAt(p, head).map((e) => base(e.name));
  const list = envs.find((n) => LIST_ENVS.has(n));
  return { bold: on("strong"), italic: on("em"), underline: on("underline"), code: on("code"), heading: headingAt(state, head)?.cmd ?? "",
           quote: envs.includes("quote") || envs.includes("quotation"), bullet: list === "itemize", ordered: list === "enumerate" };
}

export const latexKeymap = Prec.high(keymap.of([
  { key: "Mod-b", run: toggleStyle("textbf") },
  { key: "Mod-i", run: toggleStyle("emph") },
  { key: "Mod-u", run: toggleStyle("underline"), preventDefault: true },
  { key: "Enter", run: smartEnter },
  { key: "Tab", run: indentItem },
  { key: "Backspace", run: deleteItemMark },
]));

// The changes that print a bibliography from *file* at the end, where the document has none.
export function bibliographyChange(state, file) {
  const p = parsed(state.doc);
  if (!p.hasClass || !p.endDocument || p.bibs.length || p.bibitems.length || p.items.some((i) => i.type === "block" && i.cmd === "printbibliography")) return null;
  const line = state.doc.lineAt(p.bodyEnd);
  if (hasPackage(p, "biblatex")) {
    return [{ from: state.doc.lineAt(p.packageEnd).to, insert: `\n\\addbibresource{${file}}` }, { from: line.from, insert: "\\printbibliography\n\n" }];
  }
  return { from: line.from, insert: `\\bibliographystyle{${hasPackage(p, "natbib") ? "plainnat" : "plain"}}\n\\bibliography{${file.replace(/\.bib$/i, "")}}\n\n` };
}
