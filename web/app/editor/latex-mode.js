// A small StreamLanguage tokenizer for LaTeX documents (ARCHITECTURE.md §6.3), with completion,
// folding of sections and environments, and brackets that close themselves.
import { StreamLanguage, foldService } from "codemirror";
import { latexCompletions } from "./latex-complete.js";
import { SECTIONS, parsed } from "./latex-parse.js";

const NAMED = /^\\(begin|end|label|ref|eqref|pageref|autoref|[cC]ref|cite\w*|\w*cite|input|include|includegraphics|usepackage|documentclass|bibliography|addbibresource|bibliographystyle|bibitem)(?![a-zA-Z@])\*?/;

export const latexLanguage = StreamLanguage.define({
  name: "latex",
  startState: () => ({ math: null, name: false }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    if (stream.match("%")) { stream.skipToEnd(); return "comment"; }
    if (state.math) {
      if (stream.match(state.math)) { state.math = null; return "keyword"; }
      if (stream.match(/^\\[a-zA-Z@]+|^\\./)) return "string";
      stream.next();
      stream.eatWhile(/[^\\%$]/);
      return "string";
    }
    if (state.name) { // the argument of \begin, \ref, \cite, …
      if (stream.match(/^\[[^\]]*\]/)) return null;
      if (stream.match("{")) { state.name = "in"; return "bracket"; }
      if (state.name === "in" && stream.match(/^[^{}%]+/)) return "typeName";
      state.name = false;
    }
    if (stream.match("\\[")) { state.math = "\\]"; return "keyword"; }
    if (stream.match("\\(")) { state.math = "\\)"; return "keyword"; }
    if (stream.match(NAMED)) { state.name = true; return "keyword"; }
    if (stream.match(/^\\[a-zA-Z@]+\*?/)) return "keyword";
    if (stream.match(/^\\./)) return "keyword";
    if (stream.match("$$")) { state.math = "$$"; return "keyword"; }
    if (stream.match("$")) { state.math = "$"; return "keyword"; }
    if (stream.match(/^[{}[\]]/)) return "bracket";
    stream.eatWhile(/[^\\%${}[\]]/);
    if (stream.current() === "") stream.next();
    return null;
  },
  blankLine(state) { if (state.math === "$" || state.math === "\\)") state.math = null; state.name = false; },
  languageData: { commentTokens: { line: "%" }, autocomplete: latexCompletions, closeBrackets: { brackets: ["(", "[", "{", "$"] } },
});

// A section folds up to the next one of its level or above, an environment between its ends.
export const latexFold = foldService.of((state, lineStart, lineEnd) => {
  const p = parsed(state.doc);
  const heading = p.headings.find((h) => h.from >= lineStart && h.from <= lineEnd);
  if (heading) {
    const next = p.headings.find((h) => h.from > heading.from && h.level <= SECTIONS[heading.cmd]);
    let to = next ? next.from - 1 : p.bodyEnd - (p.bodyEnd < state.doc.length ? 1 : 0);
    while (to > lineEnd && /\s/.test(state.sliceDoc(to - 1, to))) to--;
    return to > lineEnd ? { from: lineEnd, to } : null;
  }
  const env = p.envs.find((e) => e.closed && e.from >= lineStart && e.from <= lineEnd && e.bodyTo > lineEnd);
  return env ? { from: Math.max(env.bodyFrom, Math.min(lineEnd, env.bodyTo)), to: env.bodyTo } : null;
});
