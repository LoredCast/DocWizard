// Which file and engine an encrypted LaTeX project is built with (web/app/preview/latex-root.js).
import assert from "node:assert/strict";
import { test } from "node:test";
import { latexEngine, latexRoot } from "../../web/app/preview/latex-root.js";

const f = (path, text) => ({ path, text });
const ROOT = "\\documentclass{article}\n";

test("the open root, else main.tex, else the one nearest the top", () => {
  const files = [f("a/deep.tex", ROOT), f("z.tex", ROOT), f("main.tex", ROOT), f("part.tex", "\\section{A}"), f("no.tex", "% \\documentclass{x}")];
  assert.equal(latexRoot(files, "z.tex"), "z.tex");
  assert.equal(latexRoot(files, "part.tex"), "main.tex");
  assert.equal(latexRoot(files.filter((x) => x.path !== "main.tex"), "part.tex"), "z.tex");
  assert.equal(latexRoot([files[4], { path: "logo.png", bytes: new Uint8Array(3) }], "no.tex"), null);
});

test("the engine a comment asks for, else the one the packages need", () => {
  assert.equal(latexEngine([f("main.tex", `% !TEX program = XeLaTeX\n${ROOT}`)], "main.tex"), "xelatex");
  assert.equal(latexEngine([f("main.tex", ROOT), f("style.sty", "\\RequirePackage[x]{fontspec}")], "main.tex"), "lualatex");
  assert.equal(latexEngine([f("main.tex", `${ROOT}\\usepackage{xeCJK}`)], "main.tex"), "xelatex");
  assert.equal(latexEngine([f("main.tex", `${ROOT}% \\usepackage{fontspec}`)], "main.tex"), "pdflatex");
});
