// What a LaTeX document consists of (ARCHITECTURE.md §6.3): one pass over the text that finds the
// preamble, sections, environments, math, lists, references, citations, labels, macros and the
// commands the visual view draws. It isn't TeX: macros aren't expanded and category codes don't
// change. Everything it reports is a range of the text, so views, commands and checks agree on where
// things are. No DOM and no editor here: the stats worker and the tests use it too.

export const SECTIONS = {
  part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6,
};
export const MATH_ENVS = new Set(["math", "displaymath", "equation", "align", "gather", "multline", "eqnarray", "flalign", "alignat", "dmath"]);
export const VERBATIM_ENVS = new Set(["verbatim", "Verbatim", "lstlisting", "minted", "comment", "filecontents", "luacode"]);
export const LIST_ENVS = new Set(["itemize", "enumerate", "description"]);
export const TABLE_ENVS = new Set(["tabular", "tabularx", "tabulary", "longtable", "array"]);

// Commands whose argument is running text that looks different.
export const STYLE_CMDS = {
  textbf: "strong", textit: "em", emph: "em", textsl: "em", underline: "underline", uline: "underline",
  texttt: "code", textsc: "smallcaps", textsuperscript: "sup", textsubscript: "sub", sout: "strike", st: "strike",
  enquote: "quoted", textsf: "sans", textrm: "plain", textmd: "plain", textup: "plain", textnormal: "plain", hl: "mark",
};
export const REF_CMDS = new Set(["ref", "eqref", "pageref", "autoref", "nameref", "cref", "Cref", "vref", "subref", "hyperref"]);
export const CITE_CMDS = new Set(["cite", "citep", "citet", "citealt", "citealp", "citeauthor", "citeyear", "citeyearpar",
  "parencite", "textcite", "footcite", "autocite", "smartcite", "supercite", "fullcite", "footfullcite", "nocite",
  "Parencite", "Textcite", "Autocite", "Cite", "Citet", "Citep", "citetitle"]);
const MACRO_CMDS = new Set(["newcommand", "renewcommand", "providecommand", "DeclareMathOperator", "def",
  "NewDocumentCommand", "RenewDocumentCommand"]);
// Commands whose arguments are names, not text (no typing helpers, no spell checking there).
const NAME_CMDS = new Set(["label", "input", "include", "includegraphics", "usepackage", "RequirePackage", "documentclass",
  "bibliography", "bibliographystyle", "addbibresource", "url", "pagestyle", "thispagestyle", "vspace", "hspace",
  "setlength", "addtolength", "setcounter", "geometry", "hypersetup", "graphicspath", "includeonly", "selectlanguage",
  "foreignlanguage", "color", "definecolor", "lstset", "usetikzlibrary", "href", ...REF_CMDS, ...CITE_CMDS]);

const LETTER = /[a-zA-Z@]/;
const isBlankLine = (text, i) => /^\n[ \t]*\n/.test(text.slice(i, i + 200));

// The index of the brace or bracket closing the one at *open*, or -1. A blank line ends the search
// unless *long* (a footnote or a macro may hold paragraphs), and so does *limit*.
export function closing(text, open, { long = false, limit = 20000 } = {}) {
  const a = text[open], b = a === "[" ? "]" : "}";
  let depth = 0;
  const end = Math.min(text.length, open + limit);
  for (let i = open; i < end; i++) {
    const c = text[i];
    if (c === "\\") { i++; continue; }
    if (c === "%") { while (i + 1 < end && text[i + 1] !== "\n") i++; continue; }
    if (c === "\n" && !long && isBlankLine(text, i)) return -1;
    if (a === "[" && c === "{") { // brackets inside braces don't count
      const j = closing(text, i, { long, limit: end - i });
      if (j < 0) return -1;
      i = j;
      continue;
    }
    if (c === a) depth++;
    else if (c === b && --depth === 0) return i;
  }
  return -1;
}

// Past spaces, and at most one line break, to the next argument.
function skipSpace(text, i) {
  let j = i, breaks = 0;
  while (j < text.length && /\s/.test(text[j])) if (text[j++] === "\n" && ++breaks > 1) return i;
  return j;
}

// The [optional] and {required} arguments after position *i*: [{ from, to, optional }], where from and
// to enclose the content without its brackets.
export function argsAt(text, i, max = 4, opts = {}) {
  const out = [];
  let end = i;
  while (out.length < max) {
    const j = skipSpace(text, end);
    if (text[j] !== "{" && text[j] !== "[") break;
    if (text[j] === "[" && (j > end + 1 || out.some((a) => !a.optional))) {
      // "[" on the next line, or after {…}, is more often text than an argument.
      if (text.slice(end, j).includes("\n") || !opts.bracketsAfter) break;
    }
    const c = closing(text, j, opts);
    if (c < 0) return { args: out, end, open: j };
    out.push({ from: j + 1, to: c, optional: text[j] === "[" });
    end = c + 1;
  }
  return { args: out, end, open: -1 };
}

// Accents and characters as commands: \"a, \'{e}, \ss.
const ACCENTS = { '"': "\u0308", "'": "\u0301", "`": "\u0300", "^": "\u0302", "~": "\u0303", "=": "\u0304", ".": "\u0307",
  c: "\u0327", v: "\u030c", u: "\u0306", H: "\u030b", k: "\u0328", r: "\u030a" };
export const CHAR_CMDS = {
  ss: "ß", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", aa: "å", AA: "Å", o: "ø", O: "Ø", l: "ł", L: "Ł", i: "ı",
  ldots: "…", dots: "…", textellipsis: "…", textendash: "–", textemdash: "—", textbackslash: "\\", textasciitilde: "~",
  textasciicircum: "^", LaTeX: "LaTeX", TeX: "TeX", LaTeXe: "LaTeX2ε", S: "§", P: "¶", copyright: "©", textcopyright: "©",
  texteuro: "€", euro: "€", pounds: "£", textregistered: "®", texttrademark: "™", textdegree: "°", textbar: "|",
  textless: "<", textgreater: ">", quotedblbase: "„", glqq: "„", grqq: "“", textquotedblleft: "“",
  textquotedblright: "”", textbullet: "•", textunderscore: "_", dag: "†", ddag: "‡", quad: "\u2003", qquad: "\u2003\u2003",
};

const envBase = (name) => name.replace(/\*$/, "");

// The whole document as constructs in order of appearance.
export function parseLatex(text) {
  const doc = {
    text,
    hasClass: false, docClass: "", classOptions: "", classRange: null,
    preambleEnd: 0, // past \begin{document}; 0 when this file has none (a chapter)
    bodyEnd: text.length,
    packages: new Set(), packageEnd: -1,
    items: [], // everything the visual view can draw, sorted by start; may nest
    math: [], // { from, to, bodyFrom, bodyTo, display, env, label, n }
    envs: [], // { name, from, bodyFrom, bodyTo, to, depth, closed }
    headings: [], // { level, title, from, to, cmd, label }
    labels: [], // { id, kind, n, caption, pos }
    refs: [], cites: [], // { ids: [{ id, from, to }], cmd, from, to }
    bibitems: [], macros: new Map(), theorems: new Map(),
    includes: [], // \input and \include: { path, from, to, cmd }
    bibs: [], comments: [], names: [], // argument ranges that aren't text
    title: null, author: null, date: null, maketitle: false,
    problems: [], // { from, to, code, name }
  };
  const count = { figure: 0, table: 0, equation: 0, theorem: 0 };
  const secCount = [0, 0, 0, 0, 0, 0, 0];
  const stack = []; // open environments
  let lastHeading = null;
  const groups = []; // positions of { not yet closed
  const n = text.length;

  const push = (item) => { doc.items.push(item); return item; };

  const label = (id, pos) => {
    const float = [...stack].reverse().find((e) => /^(figure|table|wrapfigure|SCfigure|longtable|sidewaystable|sidewaysfigure|algorithm|lstlisting)\*?$/.test(e.name));
    const thm = [...stack].reverse().find((e) => doc.theorems.has(e.name));
    const item = [...stack].reverse().find((e) => e.name === "enumerate");
    let entry;
    if (float) {
      const kind = /table/.test(float.name) ? "table" : /figure/.test(float.name) ? "figure" : "listing";
      entry = { id, kind, n: float.n ? String(float.n) : "", caption: float.caption ?? "", env: float, pos };
      if (!float.caption) (float.waiting ??= []).push(entry);
    } else if (thm) entry = { id, kind: "theorem", n: "", caption: doc.theorems.get(thm.name), pos };
    else if (item && item.items) entry = { id, kind: "item", n: String(item.items), caption: "", pos };
    else if (lastHeading) {
      entry = { id, kind: "section", n: lastHeading.number, caption: lastHeading.title, pos };
      if (!lastHeading.label) lastHeading.label = id;
    } else entry = { id, kind: "section", n: "", caption: "", pos };
    doc.labels.push(entry);
  };

  // A piece of math: its label and number; labels in align and gather are all collected.
  const math = (from, to, bodyFrom, bodyTo, display, env = "") => {
    const body = text.slice(bodyFrom, bodyTo);
    const m = { type: "math", from, to, bodyFrom, bodyTo, display, env, label: "", n: "" };
    const numbered = env && !env.endsWith("*") && !["math", "displaymath"].includes(env);
    const found = [...body.matchAll(/\\label\s*\{([^{}]*)\}/g)];
    if (numbered) {
      const rows = /^(align|gather|eqnarray|flalign|alignat)$/.test(env) ? body.split(/\\\\/) : [body];
      const first = count.equation + 1;
      let at = bodyFrom;
      for (const row of rows) {
        const plain = /\\(nonumber|notag)\b/.test(row) || (rows.length > 1 && !row.trim());
        if (!plain) count.equation += 1;
        for (const l of row.matchAll(/\\label\s*\{([^{}]*)\}/g)) {
          doc.labels.push({ id: l[1], kind: "equation", n: plain ? "" : String(count.equation), caption: mathCaption(body), pos: at + l.index });
        }
        at += row.length + 2;
      }
      m.n = count.equation > first ? `${first}–${count.equation}` : count.equation === first ? String(first) : "";
    } else {
      for (const l of found) doc.labels.push({ id: l[1], kind: "equation", n: "", caption: mathCaption(body), pos: bodyFrom + l.index });
    }
    m.label = found[0]?.[1] ?? "";
    for (const l of found) doc.names.push([bodyFrom + l.index, bodyFrom + l.index + l[0].length]);
    doc.math.push(m);
    push(m);
  };

  const mathEnd = (from, close) => {
    // Up to the closing mark: not escaped, not past a blank line.
    for (let i = from; i < n; i++) {
      if (text.startsWith(close, i)) return i;
      if (text[i] === "\\") { i++; continue; }
      if (text[i] === "%" ) { while (i + 1 < n && text[i + 1] !== "\n") i++; continue; }
      if (text[i] === "\n" && isBlankLine(text, i)) return -1;
    }
    return -1;
  };

  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === "%") {
      let j = text.indexOf("\n", i);
      if (j < 0) j = n;
      doc.comments.push([i, j]);
      i = j;
      continue;
    }
    if (c === "{") { groups.push(i); i++; continue; }
    if (c === "}") {
      if (groups.length) groups.pop();
      else doc.problems.push({ code: "extra-brace", from: i, to: i + 1, name: "}" });
      i++;
      continue;
    }
    if (c === "$") {
      const double = text[i + 1] === "$";
      const mark = double ? "$$" : "$";
      const end = mathEnd(i + mark.length, mark);
      if (end < 0) {
        doc.problems.push({ code: "open-math", from: i, to: i + mark.length, name: mark });
        i += mark.length;
        continue;
      }
      math(i, end + mark.length, i + mark.length, end, double);
      i = end + mark.length;
      continue;
    }
    if (c === "~") { push({ type: "char", from: i, to: i + 1, char: "\u00a0" }); i++; continue; }
    if (c === "`" || c === "'") {
      if (text[i + 1] === c) { push({ type: "char", from: i, to: i + 2, char: c === "`" ? "“" : "”" }); i += 2; continue; }
      i++;
      continue;
    }
    if (c === "-" && text[i + 1] === "-") {
      const three = text[i + 2] === "-";
      push({ type: "char", from: i, to: i + (three ? 3 : 2), char: three ? "—" : "–" });
      i += three ? 3 : 2;
      while (text[i] === "-") i++;
      continue;
    }
    if (c !== "\\") { i++; continue; }

    // A command.
    const from = i;
    const next = text[i + 1] ?? "";
    if (!LETTER.test(next)) {
      if (next === "[" || next === "(") {
        const close = next === "[" ? "\\]" : "\\)";
        const end = mathEnd(i + 2, close);
        if (end < 0) {
          doc.problems.push({ code: "open-math", from: i, to: i + 2, name: `\\${next}` });
          i += 2;
          continue;
        }
        math(i, end + 2, i + 2, end, next === "[");
        i = end + 2;
        continue;
      }
      if (next === "\\") {
        const { end } = argsAt(text, text[i + 2] === "*" ? i + 3 : i + 2, 1);
        const to = text[i + 2] === "[" || text[i + 2] === "*" ? end : i + 2;
        push({ type: "break", from, to });
        i = to;
        continue;
      }
      if ("%&#_${}".includes(next) && next) push({ type: "char", from, to: i + 2, char: next });
      else if (next === "," || next === ";" || next === " " || next === ":") push({ type: "char", from, to: i + 2, char: "\u2009" });
      else if (next === "-" || next === "/") push({ type: "char", from, to: i + 2, char: "" });
      else if (ACCENTS[next]) {
        const m = /^\s*(?:\{\\?([a-zA-Z])\}|\\?([a-zA-Z]))/.exec(text.slice(i + 2, i + 10));
        if (m) {
          push({ type: "char", from, to: i + 2 + m[0].length, char: ((m[1] ?? m[2]) + ACCENTS[next]).normalize("NFC") });
          i += 2 + m[0].length;
          continue;
        }
      }
      i += 2;
      continue;
    }
    let j = i + 1;
    while (j < n && LETTER.test(text[j])) j++;
    const name = text.slice(i + 1, j);
    const star = text[j] === "*";
    const after = star ? j + 1 : j;

    if (name === "begin") {
      const m = /^\s*\{([^{}\n]*)\}/.exec(text.slice(j, j + 80));
      if (!m) { i = j; continue; }
      const env = m[1];
      const head = j + m[0].length;
      if (env === "document") {
        doc.preambleEnd = head;
        doc.docRange = { from, to: head };
        i = head;
        continue;
      }
      if (MATH_ENVS.has(envBase(env)) || VERBATIM_ENVS.has(envBase(env))) {
        const close = `\\end{${env}}`;
        const end = text.indexOf(close, head);
        if (end < 0) {
          doc.problems.push({ code: "open-env", from, to: head, name: env });
          i = head;
          continue;
        }
        if (MATH_ENVS.has(envBase(env))) {
          const skip = envBase(env) === "alignat" ? argsAt(text, head, 1).end : head;
          math(from, end + close.length, skip, end, env !== "math", env);
        } else {
          const e = { name: env, from, bodyFrom: head, bodyTo: end, to: end + close.length, depth: stack.length, closed: true, verbatim: true };
          doc.envs.push(e);
          push({ type: "env", env: e, from, to: e.to });
        }
        i = end + close.length;
        continue;
      }
      const e = { name: env, from, headTo: head, bodyFrom: head, bodyTo: -1, to: -1, depth: stack.length, closed: false, items: 0, args: [] };
      const isTable = TABLE_ENVS.has(envBase(env));
      const { args, end } = argsAt(text, head, isTable && envBase(env) !== "tabular" && env !== "longtable" ? 3 : 2);
      // Only a table's columns, a theorem's name and placement options belong to \begin.
      e.args = args;
      if (isTable || /^(minipage|wrapfigure|multicols|adjustbox|column|thebibliography|subfigure|tikzpicture)$/.test(envBase(env))) e.bodyFrom = end;
      else if (args[0]?.optional) e.bodyFrom = args[0].to + 1;
      if (/^(figure|wrapfigure|SCfigure|sidewaysfigure)$/.test(envBase(env))) e.n = ++count.figure;
      if (/^(table|sidewaystable|longtable)$/.test(envBase(env))) e.n = ++count.table;
      stack.push(e);
      doc.envs.push(e);
      push({ type: "env", env: e, from, to: -1 });
      doc.names.push([from, e.bodyFrom]);
      i = e.bodyFrom;
      continue;
    }
    if (name === "end") {
      const m = /^\s*\{([^{}\n]*)\}/.exec(text.slice(j, j + 80));
      if (!m) { i = j; continue; }
      const env = m[1];
      const to = j + m[0].length;
      doc.names.push([from, to]);
      if (env === "document") { doc.bodyEnd = from; doc.endDocument = { from, to }; doc.after = to; i = n; break; }
      const at = stack.map((e) => e.name).lastIndexOf(env);
      if (at < 0) doc.problems.push({ code: "extra-end", from, to, name: env });
      else {
        for (const open of stack.splice(at + 1)) doc.problems.push({ code: "open-env", from: open.from, to: open.headTo, name: open.name });
        const e = stack.pop();
        e.bodyTo = from;
        e.to = to;
        e.closed = true;
      }
      i = to;
      continue;
    }

    if (name === "verb" || name === "lstinline") {
      const mark = text[after];
      const end = mark && !/[a-zA-Z\s]/.test(mark) ? text.indexOf(mark === "{" ? "}" : mark, after + 1) : -1;
      if (end > 0 && !text.slice(after, end).includes("\n")) {
        push({ type: "style", style: "code", from, open: after + 1, close: end, to: end + 1, verb: true });
        i = end + 1;
        continue;
      }
      i = after;
      continue;
    }

    if (name in SECTIONS) {
      const { args, end, open } = argsAt(text, after, 2);
      const title = args.find((a) => !a.optional);
      if (!title) {
        if (open >= 0) doc.problems.push({ code: "open-brace", from: open, to: open + 1, name: `\\${name}` });
        i = after;
        continue;
      }
      const level = SECTIONS[name];
      let number = "";
      if (!star && level >= 1 && level <= 4) {
        secCount[level] += 1;
        for (let k = level + 1; k < secCount.length; k++) secCount[k] = 0;
        const parts = secCount.slice(secCount[1] ? 1 : 2, level + 1);
        number = parts.join(".");
      }
      lastHeading = { level, cmd: name, star, title: plainText(text.slice(title.from, title.to)), number, from, to: end,
                      titleFrom: title.from, titleTo: title.to, label: "" };
      doc.headings.push(lastHeading);
      push({ type: "heading", heading: lastHeading, from, open: title.from, close: title.to, to: end });
      i = title.from; // the title can hold emphasis and math
      groups.push(title.from - 1);
      continue;
    }

    if (name in STYLE_CMDS) {
      const { args, open } = argsAt(text, after, 1);
      if (args[0] && !args[0].optional) {
        push({ type: "style", style: STYLE_CMDS[name], cmd: name, from, open: args[0].from, close: args[0].to, to: args[0].to + 1 });
        i = args[0].from;
        groups.push(args[0].from - 1);
        continue;
      }
      if (open >= 0) doc.problems.push({ code: "open-brace", from: open, to: open + 1, name: `\\${name}` });
      i = after;
      continue;
    }

    if (name === "item") {
      const env = stack[stack.length - 1];
      const opt = text[after] === "[" || (text[after] === " " && text[after + 1] === "[") ? argsAt(text, after, 1).args[0] : null;
      const depth = stack.filter((e) => LIST_ENVS.has(envBase(e.name))).length;
      const same = env ? stack.filter((e) => envBase(e.name) === envBase(env.name)).length : 0;
      const numbered = env && envBase(env.name) === "enumerate" && !opt;
      if (numbered) env.items += 1;
      let to = opt ? opt.to + 1 : after;
      while (text[to] === " " || text[to] === "\t") to++;
      push({ type: "item", from, to, depth, same, list: env ? envBase(env.name) : "", n: numbered ? env.items : 0,
             label: opt ? { from: opt.from, to: opt.to } : null, stray: !env });
      if (opt) { i = opt.from; } else i = after;
      continue;
    }

    if (name === "label") {
      const { args, end } = argsAt(text, after, 1);
      if (args[0]) {
        label(text.slice(args[0].from, args[0].to).trim(), from);
        push({ type: "label", id: text.slice(args[0].from, args[0].to).trim(), from, to: end });
        doc.names.push([from, end]);
      }
      i = args[0] ? end : after;
      continue;
    }

    if (REF_CMDS.has(name) || CITE_CMDS.has(name)) {
      const cite = CITE_CMDS.has(name);
      const { args, end } = argsAt(text, after, cite ? 3 : name === "hyperref" ? 2 : 1);
      const arg = name === "hyperref" ? args[0] : args.find((a) => !a.optional);
      if (arg) {
        const ids = [];
        const inner = text.slice(arg.from, arg.to);
        let at = 0;
        for (const part of inner.split(",")) {
          const id = part.trim();
          if (id) { const s = arg.from + at + part.indexOf(id); ids.push({ id, from: s, to: s + id.length }); }
          at += part.length + 1;
        }
        const notes = args.filter((a) => a.optional).map((a) => text.slice(a.from, a.to));
        const to = name === "hyperref" ? end : arg.to + 1;
        const entry = { type: cite ? "cite" : "ref", cmd: name, ids, notes, from, to };
        if (name === "hyperref") {
          const body = args.find((a) => !a.optional);
          if (body) push({ type: "link", from, open: body.from, close: body.to, to: body.to + 1, url: `#${ids[0]?.id ?? ""}` });
        } else push(entry);
        (cite ? doc.cites : doc.refs).push(entry);
        doc.names.push([from, to]);
        i = to;
        continue;
      }
      i = after;
      continue;
    }

    if (name === "footnote" || name === "thanks") {
      const { args } = argsAt(text, after, 2, { long: true, limit: 8000 });
      const body = args.find((a) => !a.optional);
      if (body) {
        const inner = parseInner(text, body.from, body.to);
        doc.cites.push(...inner.cites);
        doc.refs.push(...inner.refs);
        push({ type: "note", from, open: body.from, close: body.to, to: body.to + 1, thanks: name === "thanks" });
        i = body.to + 1;
        continue;
      }
      i = after;
      continue;
    }

    if (name === "href") {
      const { args, end } = argsAt(text, after, 2);
      if (args.length === 2) {
        push({ type: "link", from, open: args[1].from, close: args[1].to, to: end, url: text.slice(args[0].from, args[0].to) });
        doc.names.push([from, args[1].from]);
        i = args[1].from;
        groups.push(args[1].from - 1);
        continue;
      }
      i = after;
      continue;
    }
    if (name === "url" || name === "path") {
      const { args, end } = argsAt(text, after, 1);
      if (args[0]) {
        push({ type: "link", from, open: args[0].from, close: args[0].to, to: end, url: text.slice(args[0].from, args[0].to) });
        doc.names.push([from, end]);
        i = end;
        continue;
      }
      i = after;
      continue;
    }

    if (name === "includegraphics") {
      const { args, end } = argsAt(text, after, 2);
      const file = args.find((a) => !a.optional);
      if (file) {
        push({ type: "image", path: text.slice(file.from, file.to).trim(), options: args[0]?.optional ? text.slice(args[0].from, args[0].to) : "",
               optionsRange: args[0]?.optional ? args[0] : null, pathRange: file, from, to: end });
        doc.names.push([from, end]);
        i = end;
        continue;
      }
      i = after;
      continue;
    }

    if (name === "caption") {
      const { args } = argsAt(text, after, 2, { long: true, limit: 8000 });
      const body = args.find((a) => !a.optional);
      if (body) {
        const float = [...stack].reverse().find((e) => e.n !== undefined);
        const caption = plainText(text.slice(body.from, body.to));
        if (float && !float.caption) {
          float.caption = caption;
          for (const l of float.waiting ?? []) l.caption = caption;
        }
        push({ type: "caption", from, open: body.from, close: body.to, to: body.to + 1, env: float ?? null });
        i = body.from;
        groups.push(body.from - 1);
        continue;
      }
      i = after;
      continue;
    }

    if (name === "title" || name === "author" || name === "date" || name === "subtitle" || name === "institute") {
      const { args, end } = argsAt(text, after, 2, { long: true, limit: 4000 });
      const body = args.find((a) => !a.optional);
      if (body) {
        const entry = { from, open: body.from, close: body.to, to: end, value: text.slice(body.from, body.to) };
        if (!doc[name]) doc[name] = entry;
        push({ type: "titlepart", part: name, ...entry });
        doc.names.push([from, body.from]);
        i = body.from;
        groups.push(body.from - 1);
        continue;
      }
      i = after;
      continue;
    }

    if (name === "documentclass") {
      const { args, end } = argsAt(text, after, 2);
      const cls = args.find((a) => !a.optional);
      if (cls) {
        doc.hasClass = true;
        doc.docClass = text.slice(cls.from, cls.to).trim();
        doc.classOptions = args[0]?.optional ? text.slice(args[0].from, args[0].to) : "";
        doc.classRange = { from, to: end };
        doc.packageEnd = Math.max(doc.packageEnd, end);
        doc.names.push([from, end]);
      }
      i = cls ? end : after;
      continue;
    }
    if (name === "usepackage" || name === "RequirePackage") {
      const { args, end } = argsAt(text, after, 2);
      const pkg = args.find((a) => !a.optional);
      if (pkg) {
        for (const p of text.slice(pkg.from, pkg.to).split(",")) if (p.trim()) doc.packages.add(p.trim());
        doc.packageEnd = Math.max(doc.packageEnd, end);
        doc.names.push([from, end]);
      }
      i = pkg ? end : after;
      continue;
    }
    if (name === "input" || name === "include" || name === "subfile") {
      const { args, end } = argsAt(text, after, 1);
      if (args[0]) {
        const entry = { path: text.slice(args[0].from, args[0].to).trim(), cmd: name, from, to: end };
        doc.includes.push(entry);
        push({ type: "include", ...entry });
        doc.names.push([from, end]);
      }
      i = args[0] ? end : after;
      continue;
    }
    if (name === "bibliography" || name === "addbibresource" || name === "printbibliography" || name === "tableofcontents"
        || name === "listoffigures" || name === "listoftables" || name === "newpage" || name === "clearpage"
        || name === "cleardoublepage" || name === "pagebreak" || name === "maketitle" || name === "appendix") {
      const { args, end } = argsAt(text, after, 1);
      const takes = name === "bibliography" || name === "addbibresource" || name === "printbibliography";
      const to = takes && args[0] ? end : after;
      if (name === "bibliography" || name === "addbibresource") {
        for (const p of text.slice(args[0]?.from ?? 0, args[0]?.to ?? 0).split(",")) if (p.trim()) doc.bibs.push(p.trim());
      }
      if (name === "maketitle") doc.maketitle = true;
      push({ type: "block", cmd: name, from, to });
      doc.names.push([from, to]);
      i = to;
      continue;
    }
    if (name === "bibitem") {
      const { args, end } = argsAt(text, after, 2);
      const key = args.find((a) => !a.optional);
      if (key) {
        const stop = text.slice(end, end + 2000).search(/\\bibitem|\\end\{thebibliography\}/);
        doc.bibitems.push({ id: text.slice(key.from, key.to).trim(), pos: from,
                            text: plainText(text.slice(end, stop < 0 ? end + 200 : Math.min(end + stop, end + 300))) });
        doc.names.push([from, end]);
      }
      i = key ? end : after;
      continue;
    }
    if (MACRO_CMDS.has(name)) {
      const macro = readMacro(text, name, after);
      if (macro) {
        doc.macros.set(macro.name, macro);
        doc.names.push([from, macro.end]);
        i = macro.end;
        continue;
      }
      i = after;
      continue;
    }
    if (name === "newtheorem") {
      const { args, end } = argsAt(text, after, 4, { bracketsAfter: true });
      const req = args.filter((a) => !a.optional);
      if (req.length >= 2) {
        doc.theorems.set(text.slice(req[0].from, req[0].to).trim(), text.slice(req[1].from, req[1].to).trim());
        doc.names.push([from, end]);
      }
      i = req.length ? end : after;
      continue;
    }
    if (name in CHAR_CMDS) {
      // \LaTeX{} and "\ss " end at their empty group or space.
      const m = /^(\{\}| )?/.exec(text.slice(j, j + 2));
      const eats = m[0] === "{}" || (m[0] === " " && !["quad", "qquad"].includes(name)) ? m[0].length : 0;
      push({ type: "char", from, to: j + eats, char: CHAR_CMDS[name] });
      i = j + eats;
      continue;
    }
    if (name.length === 1 && ACCENTS[name]) {
      const m = /^\s*\{([a-zA-Z])\}/.exec(text.slice(j, j + 6));
      if (m) {
        push({ type: "char", from, to: j + m[0].length, char: (m[1] + ACCENTS[name]).normalize("NFC") });
        i = j + m[0].length;
        continue;
      }
    }
    if (["centering", "noindent", "raggedright", "raggedleft", "par", "smallskip", "medskip", "bigskip", "vfill", "hfill",
         "protect", "null", "sloppy", "small", "footnotesize", "scriptsize", "tiny", "normalsize", "large", "Large", "LARGE",
         "huge", "Huge", "itshape", "bfseries", "ttfamily", "scshape", "sffamily", "frontmatter", "mainmatter", "backmatter"].includes(name)) {
      push({ type: "setting", cmd: name, from, to: after });
      i = after;
      continue;
    }
    if (NAME_CMDS.has(name)) {
      const { args, end } = argsAt(text, after, 3, { bracketsAfter: true });
      if (args.length) doc.names.push([from, end]);
      if (["vspace", "hspace", "bibliographystyle", "pagestyle", "thispagestyle"].includes(name)) push({ type: "setting", cmd: name, from, to: end });
      i = args.length ? end : after;
      continue;
    }
    i = after;
  }
  for (const e of stack) {
    doc.problems.push({ code: "open-env", from: e.from, to: e.headTo, name: e.name });
    e.bodyTo = e.to = e.bodyFrom;
  }
  for (const g of groups.slice(-20)) doc.problems.push({ code: "open-brace", from: g, to: g + 1, name: "{" });
  for (const item of doc.items) if (item.type === "env") item.to = item.env.to;
  doc.problems.sort((a, b) => a.from - b.from);
  return doc;
}

// References and citations inside a footnote, which is skipped as a whole.
function parseInner(text, from, to) {
  const cites = [], refs = [];
  const re = /\\([a-zA-Z]+)\*?\s*(?:\[[^\]]*\]\s*)*\{([^{}]*)\}/g;
  re.lastIndex = from;
  for (let m = re.exec(text); m && m.index < to; m = re.exec(text)) {
    const list = CITE_CMDS.has(m[1]) ? cites : REF_CMDS.has(m[1]) ? refs : null;
    if (!list) { re.lastIndex = m.index + m[1].length + 1; continue; }
    const at = m.index + m[0].length - 1 - m[2].length;
    let off = 0;
    const ids = [];
    for (const part of m[2].split(",")) {
      const id = part.trim();
      if (id) { const s = at + off + part.indexOf(id); ids.push({ id, from: s, to: s + id.length }); }
      off += part.length + 1;
    }
    list.push({ cmd: m[1], ids, notes: [], from: m.index, to: m.index + m[0].length });
  }
  return { cites, refs };
}

function readMacro(text, cmd, at) {
  if (cmd === "def") {
    const m = /^\s*\\([a-zA-Z@]+)((?:#\d)*)\s*(?=\{)/.exec(text.slice(at, at + 100));
    if (!m) return null;
    const open = at + m[0].length;
    const close = closing(text, open, { long: true });
    return close < 0 ? null : { name: m[1], args: m[2].length / 2, body: text.slice(open + 1, close), end: close + 1 };
  }
  // \newcommand{\name}[2][default]{body}, \newcommand\name{body}
  const star = text[at] === "*" ? at + 1 : at;
  const m = /^\s*(?:\{\s*\\([a-zA-Z@]+)\s*\}|\\([a-zA-Z@]+))/.exec(text.slice(star, star + 100));
  if (!m) return null;
  const name = m[1] ?? m[2];
  if (cmd.endsWith("DocumentCommand")) {
    const { args, end } = argsAt(text, star + m[0].length, 2, { long: true });
    if (args.length < 2) return null;
    return { name, args: (text.slice(args[0].from, args[0].to).match(/[mo]/g) ?? []).length, body: text.slice(args[1].from, args[1].to), end };
  }
  const { args, end } = argsAt(text, star + m[0].length, 3, { long: true });
  const body = args.find((a) => !a.optional);
  if (!body) return null;
  if (cmd === "DeclareMathOperator") {
    return { name, args: 0, body: `\\operatorname${star > at ? "*" : ""}{${text.slice(body.from, body.to)}}`, end };
  }
  const num = args[0].optional ? Number.parseInt(text.slice(args[0].from, args[0].to), 10) || 0 : 0;
  return { name, args: num, optional: args.filter((a) => a.optional).length > 1, body: text.slice(body.from, body.to), end: body.to + 1 };
}

const mathCaption = (body) => body.replace(/\\label\s*\{[^{}]*\}/g, "").replace(/\s+/g, " ").trim().slice(0, 60);

// Running text without its commands: for headings, captions and word counts.
export function plainText(tex) {
  let s = tex.replace(/(?<!\\)%.*$/gm, "");
  s = s.replace(/\\(label|ref|eqref|pageref|vspace|hspace|includegraphics|index)\*?(\[[^\]]*\])?\{[^{}]*\}/g, "");
  s = s.replace(/\\[a-zA-Z]*cite[a-zA-Z]*\*?\s*(\[[^\]]*\]\s*)*\{[^{}]*\}/g, "");
  s = s.replace(/\\href\s*\{[^{}]*\}/g, "");
  s = s.replace(/\\([a-zA-Z]+)\*?(\{\}| )?/g, (m, name) => (name in CHAR_CMDS ? CHAR_CMDS[name] : ""));
  s = s.replace(/\\(["'`^~=.])\{?([a-zA-Z])\}?/g, (m, a, l) => (l + ACCENTS[a]).normalize("NFC"));
  s = s.replace(/\\\\(\[[^\]]*\])?/g, " ").replace(/\\([%&#_${}])/g, "\u0001$1").replace(/\\./g, " ");
  s = s.replace(/(?<!\u0001)[{}$]/g, "").replace(/\u0001/g, "");
  return s.replace(/``/g, "“").replace(/''/g, "”").replace(/---/g, "—").replace(/--/g, "–").replace(/~/g, " ").replace(/\s+/g, " ").trim();
}

// One parse per version of the text, however many views ask. *doc* is the editor's document (a rope) or
// anything else with a toString().
const cache = new WeakMap();
export function parsed(doc) {
  let p = cache.get(doc);
  if (!p) {
    p = parseLatex(doc.toString());
    cache.set(doc, p);
  }
  return p;
}

// The math at a position, its marks included.
export function mathAt(p, pos) {
  let lo = 0, hi = p.math.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (p.math[mid].to < pos) lo = mid + 1; else hi = mid; }
  const m = p.math[lo];
  return m && m.from <= pos && pos <= m.to ? m : null;
}
export const inMath = (p, pos) => {
  const m = mathAt(p, pos);
  return Boolean(m && pos >= m.bodyFrom && pos <= m.bodyTo);
};

// The environments around a position, the innermost first.
export function envsAt(p, pos) {
  return p.envs.filter((e) => e.closed && e.bodyFrom <= pos && pos <= e.bodyTo).reverse();
}

// Whether a position is in a comment, a preamble, or an argument that names something.
export function isNameAt(p, pos) {
  if (p.hasClass && pos < p.preambleEnd) return true;
  return p.names.some(([a, b]) => a < pos && pos < b) || p.comments.some(([a, b]) => a < pos && pos <= b);
}

// Statistics for the status bar and the outline (workers/stats.js).
export function analyseLatex(text) {
  const p = parseLatex(text);
  const top = p.headings.reduce((min, h) => Math.min(min, h.level), 9);
  let line = 1, at = 0;
  const outline = p.headings.map((h) => {
    while (at < h.from) if (text[at++] === "\n") line++;
    return { level: h.level - top + 1, title: h.title, line };
  });
  // The body without math, floats' code, names and comments; footnotes apart.
  const cut = [];
  for (const m of p.math) cut.push([m.from, m.to]);
  for (const r of p.names) cut.push(r);
  for (const r of p.comments) cut.push(r);
  for (const e of p.envs) if (e.verbatim || /^(tikzpicture|thebibliography)$/.test(e.name)) cut.push([e.from, e.to]);
  let notes = 0;
  const words = (s) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
  for (const item of p.items) {
    if (item.type !== "note") continue;
    notes += words(plainText(text.slice(item.open, item.close)));
    cut.push([item.from, item.to]);
  }
  cut.sort((a, b) => a[0] - b[0]);
  let body = "", pos = p.preambleEnd;
  for (const [a, b] of cut) {
    if (b <= pos) continue;
    if (a >= p.bodyEnd) break;
    if (a > pos) body += text.slice(pos, a);
    body += " ";
    pos = Math.max(pos, b);
  }
  body += text.slice(pos, Math.max(pos, p.bodyEnd));
  const plain = plainText(body);
  return { words: words(plain), notes, chars: plain.replace(/\s/g, "").length, outline };
}

// The running text with everything else blanked out, unit for unit, for the grammar checker (§6.8):
// { text, ranges } as in workers/grammar-text.js.
export function maskLatex(text) {
  const p = parseLatex(text);
  const ranges = [];
  const cut = (a, b) => { if (b > a) ranges.push([a, b]); };
  cut(0, p.preambleEnd);
  cut(p.bodyEnd, text.length);
  for (const r of [...p.names, ...p.comments]) cut(r[0], r[1]);
  for (const m of p.math) cut(m.from, m.to);
  const soft = []; // blanked, but words next to them are still checked
  for (const i of p.items) {
    if (i.type === "env") { if (i.env.verbatim || TABLE_ENVS.has(envBase(i.env.name)) || /^(tikzpicture|thebibliography)$/.test(i.env.name)) cut(i.env.from, i.env.to); }
    else if (i.open !== undefined && i.style !== "code") soft.push([i.from, i.open], [i.close, i.to]);
    else if (i.type === "item" || i.type === "heading") soft.push([i.from, i.to]);
    else if (i.type !== "char" && i.type !== "math") cut(i.from, i.to);
  }
  const out = text.split("");
  for (const [a, b] of [...ranges, ...soft]) for (let i = a; i < b; i++) if (out[i] !== "\n") out[i] = " ";
  const masked = out.join("").replace(/\\[a-zA-Z@]+\*?|\\[^\n]|[{}~]/g, (m) => " ".repeat(m.length));
  ranges.sort((a, b) => a[0] - b[0]);
  return { text: masked, ranges };
}

// The language the preamble sets with babel or polyglossia, as "de"; "" when it sets none.
const BABEL = { ngerman: "de-DE", german: "de-DE", naustrian: "de-AT", austrian: "de-AT", nswissgerman: "de-CH", english: "en-US", american: "en-US", USenglish: "en-US",
  british: "en-GB", UKenglish: "en-GB", canadian: "en-CA", australian: "en-AU", french: "fr", spanish: "es", italian: "it", dutch: "nl", portuguese: "pt-PT", brazilian: "pt-BR", polish: "pl" };
export function babelLanguage(text) {
  const head = text.slice(0, 20000);
  const m = /\\usepackage\[([^\]]*)\]\{babel\}/.exec(head);
  const names = m ? m[1].split(",").map((s) => s.trim().replace(/^main\s*=\s*/, "")).reverse() : [/\\setmainlanguage(?:\[[^\]]*\])?\{(\w+)\}/.exec(head)?.[1]];
  for (const n of names) if (n && BABEL[n]) return BABEL[n];
  return "";
}
