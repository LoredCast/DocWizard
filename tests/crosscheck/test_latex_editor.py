"""The LaTeX editor's modules (web/app/editor/latex-*.js): scanner, formatting, tables, completion
and problems."""

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
VENDOR = ROOT / "web" / "vendor"

# The bare names the page's import map resolves, and enough of a page for the modules to load.
PRELUDE = r"""
import assert from "node:assert/strict";
import { register } from "node:module";
const root = process.argv[1];
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
  const map = { codemirror: "${root}web/vendor/codemirror.js", temml: "${root}web/vendor/temml/temml.mjs" };
  return map[s] ? { url: map[s], shortCircuit: true } : n(s, c);
}`));
const cm = await import("codemirror");
globalThis.document = { documentElement: { lang: "en" }, querySelector: () => null };
const load = (name) => import(`${root}web/app/editor/${name}.js`);
// "|" is the cursor, «…» a selection.
function view(text) {
  const a = text.indexOf("«"), b = text.indexOf("»"), at = text.indexOf("|");
  const selection = a >= 0 ? { anchor: a, head: b - 1 } : { anchor: Math.max(0, at) };
  const doc = a >= 0 ? text.replace("«", "").replace("»", "") : at >= 0 ? text.replace("|", "") : text;
  return { state: cm.EditorState.create({ doc, selection }), composing: false,
           dispatch(...specs) { this.state = this.state.update(...specs).state; }, focus() {} };
}
function shown(v) {
  const { from, to } = v.state.selection.main, text = v.state.doc.toString();
  return from === to ? `${text.slice(0, from)}|${text.slice(from)}` : `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`;
}
const after = (command, text) => { const v = view(text); command(v); return shown(v); };
"""

PARSE = r"""
const L = await load("latex-parse");
const text = String.raw`\documentclass[11pt]{article}
\usepackage[utf8]{inputenc}
\usepackage{amsmath, graphicx}
\newcommand{\R}{\mathbb{R}}
\title{A \emph{fine} title}
\begin{document}
\section{Intro}\label{sec:intro}
Text \textbf{bold} and $x_1$ 50\% see~\ref{fig:a}, \cite[p.~4]{doe, smith}.\footnote{A note.}
\begin{figure}
  \includegraphics{a.png}
  \caption{Hello}\label{fig:a}
\end{figure}
\begin{equation}\label{eq:one} a = b \end{equation}
\begin{verbatim}
\section{Not one} $
\end{verbatim}
% \section{Nor this}
\subsection{More}
\end{document}
`;
const p = L.parseLatex(text);
assert.deepEqual(p.headings.map((h) => h.title), ["Intro", "More"]);
assert.deepEqual(p.labels.map((l) => l.id), ["sec:intro", "fig:a", "eq:one"]);
assert.deepEqual(p.cites[0].ids.map((x) => x.id), ["doe", "smith"]);
assert.ok(p.macros.has("\\R") || p.macros.has("R"));
assert.deepEqual(p.problems, []);
assert.ok(L.inMath(p, text.indexOf("x_1") + 1) && !L.inMath(p, text.indexOf("bold")));
// The grammar checker sees prose only, at the same offsets.
const masked = L.maskLatex(text);
const plain = typeof masked === "string" ? masked : masked.text;
assert.equal(plain.length, text.length);
assert.ok(plain.includes("bold") && plain.includes("Intro") && !plain.includes("textbf") && !plain.includes("Not one") && !plain.includes("smith"));
assert.equal(plain.indexOf("bold"), text.indexOf("bold"));
assert.equal(L.babelLanguage("\\usepackage[english, ngerman]{babel}"), "de-DE");
assert.equal(L.babelLanguage("\\usepackage{amsmath}"), "");
// Half-written text doesn't stop it.
for (let i = 0; i <= text.length; i += 7) L.parseLatex(text.slice(0, i));
"""

COMMANDS = r"""
const C = await load("latex-commands");
const bold = C.toggleStyle("textbf");
assert.equal(after(bold, "a «word» b"), "a \\textbf{«word»} b");
assert.equal(after(bold, "a \\textbf{«word»} b"), "a «word» b");
assert.equal(after(C.setHeading("section"), "Hello| world"), "\\section{Hello world|}");
assert.equal(after(C.setHeading("subsection"), "\\section{Hello|}\\label{x}"), "\\subsection{Hello|}\\label{x}");
assert.equal(after(C.setHeading(""), "\\section{Hello|}"), "Hello|");
// Lists go on with Enter and end with Enter on an empty point.
assert.equal(after(C.smartEnter, "\\begin{itemize}\n  \\item one|\n\\end{itemize}"), "\\begin{itemize}\n  \\item one\n  \\item |\n\\end{itemize}");
assert.ok(!after(C.smartEnter, "\\begin{itemize}\n  \\item one\n  \\item |\n\\end{itemize}\n").includes("\\item |"));
assert.match(after(C.indentItem, "\\begin{itemize}\n  \\item a\n  \\item |\n\\end{itemize}"), /\\item a\n\s*\\begin\{itemize\}\n\s*\\item \|\n\s*\\end\{itemize\}\n\\end/);
// Signs LaTeX would take for commands are escaped in prose, and left alone where they are meant.
const typed = (text, char) => { const v = view(text); return C.escapedInput(v.state, v.state.selection.main.head, char); };
assert.equal(typed("50|", "%"), "\\%");
for (const [text, char] of [["$x|$", "_"], ["\\ref{a|}", "_"], ["\\begin{tabular}{ll}a |\\end{tabular}", "&"]]) assert.equal(typed(text, char), null);
const v = view("\\documentclass{article}\n\\usepackage{hyperref}\n\\begin{document}\nx|\n\\end{document}");
C.ensurePackages(v, ["booktabs", "hyperref"]);
assert.equal(v.state.doc.toString().split("\\usepackage").length, 3);
assert.ok(shown(v).includes("\nx|\n"));
// The bibliography goes to the end, once.
const b = view("\\documentclass{article}\n\\begin{document}\nx\n\\end{document}\n");
b.dispatch({ changes: C.bibliographyChange(b.state, "refs.bib") });
assert.ok(b.state.doc.toString().includes("\\bibliography{refs}\n\n\\end{document}"));
assert.equal(C.bibliographyChange(b.state, "refs.bib"), null);
"""

COMPLETION = r"""
const K = await load("latex-complete");
const complete = async (text) => { const v = view(text); return { v, r: await K.latexCompletions(new cm.CompletionContext(v.state, v.state.selection.main.head, false)) }; };
async function accept(text, label) {
  const { v, r } = await complete(text);
  const o = r.options.find((x) => x.label === label);
  assert.ok(o, label);
  o.apply(v, o, r.from, v.state.selection.main.head);
  return v.state.doc.toString();
}
const doc = (body) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`;
assert.ok((await accept(doc("\\al|"), "\\alpha")).includes("$\\alpha$"));
assert.ok((await accept(doc("$\\al|$"), "\\alpha")).includes("\n$\\alpha$\n"));
const figure = await accept(doc("\\begin{fig|}"), "figure");
assert.ok(figure.includes("\\usepackage{graphicx}") && figure.includes("\\end{figure}"));
const { r } = await complete("\\section{Big Idea}\\label{sec:a} \\begin{figure}\\caption{C}\\label{fig:b}\\end{figure} \\ref{|");
assert.deepEqual(r.options.map((o) => o.label), ["sec:a", "fig:b"]);
const { r: hint } = await complete("\\section{Big Idea}\n\\label{|}");
assert.ok(hint.options.some((o) => o.label === "sec:big-idea"));
"""

TABLES = r"""
const { parseLatex } = await load("latex-parse");
const T = await load("latex-table");
const apply = (text, changes) => [...(Array.isArray(changes) ? changes : [changes])].sort((a, b) => b.from - a.from)
  .reduce((out, c) => out.slice(0, c.from) + (c.insert ?? "") + out.slice(c.to ?? c.from), text);
const table = (text) => T.parseTable(text, parseLatex(text).envs.find((e) => /^tabular/.test(e.name)));
const size = (text) => { const x = table(text); return [x.cols.length, x.rows.map((row) => row.cells.length).join("")]; };
const text = T.tableText(3, 3, { caption: "C", label: "tab:x", header: (i) => `H${i}` });
const tb = table(text);
assert.deepEqual(size(text), [3, "333"]);
assert.deepEqual(size(apply(text, T.addRow(text, tb, 0))), [3, "3333"]);
assert.deepEqual(size(apply(text, T.deleteRow(text, tb, 1))), [3, "33"]);
for (const c of [0, 2]) {
  assert.deepEqual(size(apply(text, T.addColumn(text, tb, c))), [4, "444"]);
  assert.deepEqual(size(apply(text, T.deleteColumn(text, tb, c))), [2, "222"]);
}
assert.notEqual(table(apply(text, T.alignColumn(tb, 1))).cols[1].align, tb.cols[1].align);
// Spans, repeated columns, and signs that aren't separators.
const odd = "\\begin{tabular}{|l|*{2}{c}|}\\hline a & b\\% \\& d & $x$ \\\\ \\multicolumn{2}{c}{wide} & z\\end{tabular}";
assert.deepEqual(size(odd), [3, "32"]);
assert.equal(table(odd).rows[0].cells[1].tex, "b\\% \\& d");
// Typing in a cell changes that cell and nothing else.
const cell = table(odd).rows[1].cells[1];
assert.equal(apply(odd, T.cellChange(odd, cell, "new")), odd.replace("& z", "& new"));
// What people type is text: signs are escaped, formulas and commands stay.
for (const s of ["50% & more", "a_b #1", "$x_1$ and 5"]) assert.equal(T.decodeText(T.encodeText(s)), s);
assert.equal(T.encodeText("50% $x_1$"), "50\\% $x_1$");
"""

PROBLEMS = r"""
const P = await load("latex-problems");
const doc = (body) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const check = (body) => P.checkText(view(doc(body)).state, null);
assert.deepEqual(check("Fine $x$ \\emph{text}. \\begin{quote}q\\end{quote}"), []);
// An environment left open is closed by its fix.
{
  const v = view(doc("\\begin{quote}\nopen"));
  const [x] = P.checkText(v.state, null);
  assert.equal(x.severity, "error");
  P.applyFix(v, x, x.fixes[0]);
  assert.ok(v.state.doc.toString().includes("\\end{quote}"));
  assert.deepEqual(P.checkText(v.state, null), []);
}
assert.equal(check("See \\ref{nope}.").length, 1);
assert.ok(check("Costs $5.").length >= 1);
// Errors of a build in plain words, at the command they are about.
const state = view(doc("Hello \\nonsense{x}.\n\na_b text\n")).state;
const built = P.buildProblems(state, [
  { severity: "error", line: 3, file: "main.tex", message: "Undefined control sequence.", context: "Hello \\nonsense" },
  { severity: "error", line: 5, file: "main.tex", message: "Missing $ inserted.", context: "a_" },
  { severity: "error", line: 6, file: "main.tex", message: "Missing $ inserted.", context: "" },
], "main.tex");
assert.equal(built.length, 2); // TeX repeats the second at the end of the paragraph
assert.equal(state.sliceDoc(built[0].from, built[0].to), "\\nonsense");
assert.ok(built[0].title.includes("nonsense"));
"""


@pytest.mark.skipif(shutil.which("node") is None or not (VENDOR / "codemirror.js").exists(), reason="needs node and vendored codemirror")
@pytest.mark.parametrize("script", [PARSE, COMMANDS, COMPLETION, TABLES, PROBLEMS], ids=["parse", "commands", "completion", "tables", "problems"])
def test_latex_editor(script):
    run = subprocess.run(["node", "--input-type=module", "-e", PRELUDE + script, ROOT.as_uri() + "/"], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
