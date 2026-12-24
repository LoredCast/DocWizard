// What the LaTeX editor knows by name (ARCHITECTURE.md §6.3): commands, environments, packages and
// document classes, each with a description in plain words for the completion list.
//
// Templates use CodeMirror's snippet fields, #{name}. `pkg` names the package a command comes from;
// picking the command adds it to the preamble. `math` commands are offered first inside math, the
// others outside.

const C = (name, info, tpl, extra = {}) => ({ name, info, tpl, ...extra });

export const COMMANDS = [
  // Structure
  C("part", "Part heading", "\\part{#{title}}"),
  C("chapter", "Chapter heading (book and report)", "\\chapter{#{title}}"),
  C("section", "Section heading", "\\section{#{title}}", { boost: 20 }),
  C("subsection", "Subsection heading", "\\subsection{#{title}}", { boost: 15 }),
  C("subsubsection", "Heading below a subsection", "\\subsubsection{#{title}}", { boost: 8 }),
  C("paragraph", "Heading at the start of a paragraph", "\\paragraph{#{title}}"),
  C("title", "Title of the document", "\\title{#{title}}"),
  C("author", "Author of the document", "\\author{#{name}}"),
  C("date", "Date on the title", "\\date{#{\\today}}"),
  C("today", "Today's date", "\\today"),
  C("maketitle", "Print the title here", "\\maketitle"),
  C("tableofcontents", "Table of contents", "\\tableofcontents"),
  C("listoffigures", "List of figures", "\\listoffigures"),
  C("listoftables", "List of tables", "\\listoftables"),
  C("appendix", "What follows is the appendix", "\\appendix"),
  C("input", "Put another file's text here", "\\input{#{file}}", { boost: 5, list: true }),
  C("include", "Another file, on a new page", "\\include{#{file}}", { list: true }),
  C("documentclass", "Kind of document", "\\documentclass{#{article}}", { list: true }),
  C("usepackage", "Load a package", "\\usepackage{#{package}}", { boost: 5, list: true }),
  C("newcommand", "Your own command", "\\newcommand{\\#{name}}[#{1}]{#{definition}}"),
  C("renewcommand", "Change an existing command", "\\renewcommand{\\#{name}}{#{definition}}"),
  C("newtheorem", "A kind of theorem", "\\newtheorem{#{theorem}}{#{Theorem}}"),
  // Text
  C("textbf", "Bold", "\\textbf{#{text}}", { boost: 25, wrap: true }),
  C("textit", "Italic", "\\textit{#{text}}", { boost: 22, wrap: true }),
  C("emph", "Emphasis", "\\emph{#{text}}", { boost: 24, wrap: true }),
  C("underline", "Underlined", "\\underline{#{text}}", { wrap: true }),
  C("texttt", "Typewriter text, for code", "\\texttt{#{text}}", { wrap: true }),
  C("textsc", "Small capitals", "\\textsc{#{text}}", { wrap: true }),
  C("textsf", "Sans serif", "\\textsf{#{text}}", { wrap: true }),
  C("textsuperscript", "Raised text", "\\textsuperscript{#{text}}", { wrap: true }),
  C("textsubscript", "Lowered text", "\\textsubscript{#{text}}", { wrap: true }),
  C("sout", "Struck through", "\\sout{#{text}}", { wrap: true, pkg: "ulem", pkgOptions: "normalem" }),
  C("textcolor", "Coloured text", "\\textcolor{#{red}}{#{text}}", { pkg: "xcolor" }),
  C("enquote", "Quotation marks of the document's language", "\\enquote{#{text}}", { wrap: true, pkg: "csquotes" }),
  C("footnote", "Footnote", "\\footnote{#{text}}", { boost: 18 }),
  C("href", "Link with text", "\\href{#{https://}}{#{text}}", { pkg: "hyperref" }),
  C("url", "Web address", "\\url{#{https://}}", { pkg: "hyperref" }),
  C("verb", "Code as typed", "\\verb|#{code}|"),
  C("item", "Next point of a list", "\\item ", { boost: 15 }),
  C("LaTeX", "The LaTeX logo", "\\LaTeX{}"),
  C("ldots", "Three dots", "\\ldots", { both: true }),
  C("textendash", "Dash between numbers", "\\textendash{}"),
  C("textemdash", "Long dash", "\\textemdash{}"),
  C("newline", "New line in a paragraph", "\\newline"),
  C("newpage", "New page", "\\newpage"),
  C("clearpage", "New page, after all figures so far", "\\clearpage"),
  C("noindent", "No indent for this paragraph", "\\noindent "),
  C("centering", "Centre what follows", "\\centering"),
  C("vspace", "Vertical space", "\\vspace{#{1em}}"),
  C("hspace", "Horizontal space", "\\hspace{#{1em}}", { both: true }),
  C("bigskip", "A blank line's space", "\\bigskip"),
  C("medskip", "Half a line's space", "\\medskip"),
  C("smallskip", "A little space", "\\smallskip"),
  C("hfill", "Push apart to the margins", "\\hfill"),
  C("small", "Smaller text from here", "\\small"),
  C("footnotesize", "Text as small as footnotes", "\\footnotesize"),
  C("large", "Larger text from here", "\\large"),
  C("SI", "Number with its unit", "\\SI{#{10}}{#{\\metre}}", { pkg: "siunitx", both: true }),
  C("qty", "Number with its unit", "\\qty{#{10}}{#{\\metre}}", { pkg: "siunitx", both: true }),
  C("num", "Number, with grouped digits", "\\num{#{12345}}", { pkg: "siunitx", both: true }),
  C("todo", "Note to yourself in the margin", "\\todo{#{note}}", { pkg: "todonotes" }),
  C("lipsum", "Placeholder text", "\\lipsum[#{1-3}]", { pkg: "lipsum" }),
  // References
  C("label", "Name this place to refer to it", "\\label{#{name}}", { boost: 12, both: true }),
  C("ref", "Number of a section, figure or table", "\\ref{#{label}}", { boost: 18, list: true, both: true }),
  C("eqref", "Number of an equation, in parentheses", "\\eqref{#{label}}", { boost: 8, list: true, pkg: "amsmath", both: true }),
  C("autoref", "Number with its word, such as Figure 2", "\\autoref{#{label}}", { list: true, pkg: "hyperref" }),
  C("cref", "Number with its word, such as fig. 2", "\\cref{#{label}}", { list: true, pkg: "cleveref" }),
  C("Cref", "The same at the start of a sentence", "\\Cref{#{label}}", { list: true, pkg: "cleveref" }),
  C("pageref", "Page of a label", "\\pageref{#{label}}", { list: true }),
  C("nameref", "Title of a section", "\\nameref{#{label}}", { list: true, pkg: "hyperref" }),
  C("cite", "Cite a source", "\\cite{#{key}}", { boost: 20, list: true }),
  C("parencite", "Citation in parentheses (biblatex)", "\\parencite{#{key}}", { list: true, pkg: "biblatex", suggestOnly: true }),
  C("textcite", "Author in the text (biblatex)", "\\textcite{#{key}}", { list: true, pkg: "biblatex", suggestOnly: true }),
  C("autocite", "Citation in the style's usual form (biblatex)", "\\autocite{#{key}}", { list: true, pkg: "biblatex", suggestOnly: true }),
  C("footcite", "Citation in a footnote (biblatex)", "\\footcite{#{key}}", { list: true, pkg: "biblatex", suggestOnly: true }),
  C("citep", "Citation in parentheses (natbib)", "\\citep{#{key}}", { list: true, pkg: "natbib", suggestOnly: true }),
  C("citet", "Author in the text (natbib)", "\\citet{#{key}}", { list: true, pkg: "natbib", suggestOnly: true }),
  C("citeauthor", "Only the author", "\\citeauthor{#{key}}", { list: true }),
  C("citeyear", "Only the year", "\\citeyear{#{key}}", { list: true }),
  C("nocite", "List a source without citing it", "\\nocite{#{*}}"),
  C("addbibresource", "Bibliography file (biblatex)", "\\addbibresource{#{references.bib}}", { list: true, pkg: "biblatex", suggestOnly: true }),
  C("printbibliography", "Print the bibliography (biblatex)", "\\printbibliography", { pkg: "biblatex", suggestOnly: true }),
  C("bibliography", "Print the bibliography (BibTeX)", "\\bibliography{#{references}}", { list: true }),
  C("bibliographystyle", "Style of the bibliography (BibTeX)", "\\bibliographystyle{#{plain}}"),
  // Figures and tables
  C("includegraphics", "Picture", "\\includegraphics[width=#{0.8}\\linewidth]{#{file}}", { boost: 10, list: true, pkg: "graphicx" }),
  C("caption", "Caption of a figure or table", "\\caption{#{text}}", { boost: 10 }),
  C("hline", "Line across the table", "\\hline"),
  C("toprule", "Line above a table", "\\toprule", { pkg: "booktabs" }),
  C("midrule", "Line below a table's header", "\\midrule", { pkg: "booktabs" }),
  C("bottomrule", "Line below a table", "\\bottomrule", { pkg: "booktabs" }),
  C("cmidrule", "Line across some columns", "\\cmidrule{#{2-3}}", { pkg: "booktabs" }),
  C("multicolumn", "One cell across columns", "\\multicolumn{#{2}}{#{c}}{#{text}}"),
  C("multirow", "One cell across rows", "\\multirow{#{2}}{*}{#{text}}", { pkg: "multirow" }),
  C("textwidth", "Width of the text", "\\textwidth"),
  C("linewidth", "Width of the line", "\\linewidth"),
  // Slides
  C("frametitle", "Title of a slide", "\\frametitle{#{title}}"),
  C("pause", "Show the rest on the next click", "\\pause"),
  // Math
  ...[
    ["frac", "Fraction", "\\frac{#{a}}{#{b}}", 25], ["dfrac", "Large fraction", "\\dfrac{#{a}}{#{b}}"],
    ["sqrt", "Square root", "\\sqrt{#{x}}", 20], ["sum", "Sum", "\\sum_{#{i=1}}^{#{n}}", 20],
    ["prod", "Product", "\\prod_{#{i=1}}^{#{n}}", 5], ["int", "Integral", "\\int_{#{a}}^{#{b}} #{f(x)}\\,dx", 15],
    ["iint", "Double integral", "\\iint_{#{D}}"], ["oint", "Closed integral", "\\oint_{#{C}}"],
    ["lim", "Limit", "\\lim_{#{x \\to 0}}", 10], ["binom", "Binomial coefficient", "\\binom{#{n}}{#{k}}"],
    ["left", "Brackets that grow", "\\left( #{x} \\right)", 8], ["text", "Words inside math", "\\text{#{text}}", 10],
    ["mathbf", "Bold letter", "\\mathbf{#{x}}", 5], ["mathbb", "Letter for a set", "\\mathbb{#{R}}", 5],
    ["mathcal", "Script letter", "\\mathcal{#{L}}"], ["mathrm", "Upright letters", "\\mathrm{#{d}}"],
    ["mathfrak", "Blackletter", "\\mathfrak{#{g}}"], ["boldsymbol", "Bold symbol", "\\boldsymbol{#{\\beta}}"],
    ["operatorname", "Named function", "\\operatorname{#{name}}"], ["vec", "Vector arrow", "\\vec{#{v}}"],
    ["hat", "Hat", "\\hat{#{x}}"], ["bar", "Bar", "\\bar{#{x}}"], ["tilde", "Tilde", "\\tilde{#{x}}"],
    ["dot", "Dot above", "\\dot{#{x}}"], ["ddot", "Two dots above", "\\ddot{#{x}}"],
    ["overline", "Line above", "\\overline{#{x}}"], ["overbrace", "Brace above", "\\overbrace{#{x}}^{#{text}}"],
    ["underbrace", "Brace below", "\\underbrace{#{x}}_{#{text}}"], ["overset", "Put above", "\\overset{#{!}}{#{=}}"],
    ["stackrel", "Put above a relation", "\\stackrel{#{!}}{#{=}}"], ["tag", "Your own equation number", "\\tag{#{*}}"],
    ["nonumber", "No number for this line", "\\nonumber"], ["intertext", "Text between lines", "\\intertext{#{text}}"],
  ].map(([n, i, tpl, boost]) => C(n, i, tpl, { math: true, boost: boost ?? 0 })),
  ...[
    ["cdot", "Product dot ·"], ["times", "Times ×"], ["div", "Division ÷"], ["pm", "Plus or minus ±"], ["mp", "Minus or plus ∓"],
    ["leq", "Less or equal ≤"], ["geq", "Greater or equal ≥"], ["neq", "Not equal ≠"], ["approx", "About equal ≈"],
    ["equiv", "Equivalent ≡"], ["sim", "Similar ∼"], ["propto", "Proportional ∝"], ["ll", "Much less ≪"], ["gg", "Much greater ≫"],
    ["infty", "Infinity ∞"], ["partial", "Partial derivative ∂"], ["nabla", "Nabla ∇"], ["in", "Element of ∈"],
    ["notin", "Not an element of ∉"], ["subset", "Subset ⊂"], ["subseteq", "Subset or equal ⊆"], ["cup", "Union ∪"],
    ["cap", "Intersection ∩"], ["setminus", "Set difference ∖"], ["emptyset", "Empty set ∅"], ["forall", "For all ∀"],
    ["exists", "There is ∃"], ["neg", "Not ¬"], ["land", "And ∧"], ["lor", "Or ∨"], ["to", "To →"], ["rightarrow", "Arrow →"],
    ["leftarrow", "Arrow ←"], ["Rightarrow", "Implies ⇒"], ["Leftrightarrow", "If and only if ⇔"], ["implies", "Implies ⟹"],
    ["iff", "If and only if ⟺"], ["mapsto", "Maps to ↦"], ["cdots", "Centred dots ⋯"], ["vdots", "Vertical dots ⋮"],
    ["ddots", "Diagonal dots ⋱"], ["mid", "Such that |"], ["parallel", "Parallel ∥"], ["perp", "Perpendicular ⊥"],
    ["angle", "Angle ∠"], ["circ", "Circle, also for degrees ∘"], ["otimes", "Tensor product ⊗"], ["oplus", "Direct sum ⊕"],
    ["langle", "Angle bracket ⟨"], ["rangle", "Angle bracket ⟩"], ["lvert", "Absolute value |"], ["rvert", "Absolute value |"],
    ["lVert", "Norm ‖"], ["rVert", "Norm ‖"], ["lfloor", "Floor ⌊"], ["rfloor", "Floor ⌋"], ["lceil", "Ceiling ⌈"], ["rceil", "Ceiling ⌉"],
    ["quad", "Wide space"], ["qquad", "Wider space"], ["prime", "Prime ′"], ["hbar", "ℏ"], ["ell", "ℓ"], ["Re", "Real part ℜ"], ["Im", "Imaginary part ℑ"],
    ["star", "Star ⋆"], ["ast", "Asterisk ∗"], ["bullet", "Bullet ∙"], ["cong", "Congruent ≅"], ["therefore", "Therefore ∴"], ["because", "Because ∵"],
    ["sin", "Sine"], ["cos", "Cosine"], ["tan", "Tangent"], ["log", "Logarithm"], ["ln", "Natural logarithm"], ["exp", "Exponential function"],
    ["min", "Minimum"], ["max", "Maximum"], ["sup", "Supremum"], ["inf", "Infimum"], ["det", "Determinant"], ["dim", "Dimension"], ["ker", "Kernel"],
    ["arg", "Argument"], ["gcd", "Greatest common divisor"], ["Pr", "Probability"],
  ].map(([n, i]) => C(n, i, `\\${n}`, { math: true })),
  ...("alpha α,beta β,gamma γ,delta δ,epsilon ϵ,varepsilon ε,zeta ζ,eta η,theta θ,vartheta ϑ,iota ι,kappa κ,lambda λ,mu μ,nu ν,xi ξ,"
    + "pi π,varpi ϖ,rho ρ,varrho ϱ,sigma σ,varsigma ς,tau τ,upsilon υ,phi ϕ,varphi φ,chi χ,psi ψ,omega ω,Gamma Γ,Delta Δ,Theta Θ,Lambda Λ,"
    + "Xi Ξ,Pi Π,Sigma Σ,Upsilon Υ,Phi Φ,Psi Ψ,Omega Ω").split(",").map((s) => {
    const [n, char] = s.split(" ");
    return C(n, char, `\\${n}`, { math: true, greek: true, boost: 3 });
  }),
];

export const COMMAND_BY_NAME = new Map(COMMANDS.map((c) => [c.name, c]));

// Environments: `body` is what stands between \begin and \end; `args` what follows \begin{name}.
const E = (name, info, body, extra = {}) => ({ name, info, body, ...extra });
export const ENVIRONMENTS = [
  E("itemize", "Bulleted list", "\\item #{}", { boost: 25 }),
  E("enumerate", "Numbered list", "\\item #{}", { boost: 24 }),
  E("description", "List of terms", "\\item[#{Term}] #{explanation}"),
  E("figure", "Picture with a caption", "\\centering\n\\includegraphics[width=#{0.8}\\linewidth]{#{file}}\n\\caption{#{Caption}}\n\\label{fig:#{name}}",
    { args: "[htbp]", pkg: "graphicx", boost: 22 }),
  E("table", "Table with a caption", "\\centering\n\\caption{#{Caption}}\n\\label{tab:#{name}}\n\\begin{tabular}{lll}\n  \\hline\n  #{A} & #{B} & #{C} \\\\\n  \\hline\n  #{1} & #{2} & #{3} \\\\\n  \\hline\n\\end{tabular}",
    { args: "[htbp]", boost: 21 }),
  E("tabular", "Rows and columns", "#{A} & #{B} \\\\\n#{1} & #{2} \\\\", { args: "{#{ll}}", boost: 5 }),
  E("tabularx", "Table as wide as the text", "#{A} & #{B} \\\\", { args: "{\\textwidth}{#{lX}}", pkg: "tabularx" }),
  E("longtable", "Table over several pages", "#{A} & #{B} \\\\", { args: "{#{ll}}", pkg: "longtable" }),
  E("equation", "Numbered equation", "#{}", { boost: 20 }),
  E("equation*", "Equation without a number", "#{}", { pkg: "amsmath" }),
  E("align", "Equations aligned at &", "#{a} &= #{b} \\\\\n#{c} &= #{d}", { pkg: "amsmath", boost: 15 }),
  E("align*", "Aligned equations without numbers", "#{a} &= #{b} \\\\\n#{c} &= #{d}", { pkg: "amsmath" }),
  E("gather", "Centred equations", "#{}", { pkg: "amsmath" }),
  E("multline", "One long equation over lines", "#{}", { pkg: "amsmath" }),
  E("cases", "Cases in braces", "#{1} & #{x > 0} \\\\\n#{0} & \\text{otherwise}", { pkg: "amsmath", math: true }),
  E("pmatrix", "Matrix in parentheses", "#{a} & #{b} \\\\\n#{c} & #{d}", { pkg: "amsmath", math: true }),
  E("bmatrix", "Matrix in brackets", "#{a} & #{b} \\\\\n#{c} & #{d}", { pkg: "amsmath", math: true }),
  E("vmatrix", "Determinant", "#{a} & #{b} \\\\\n#{c} & #{d}", { pkg: "amsmath", math: true }),
  E("aligned", "Aligned lines within an equation", "#{a} &= #{b} \\\\\n#{c} &= #{d}", { pkg: "amsmath", math: true }),
  E("split", "One equation over aligned lines", "#{a} &= #{b} \\\\\n&= #{c}", { pkg: "amsmath", math: true }),
  E("array", "Rows and columns in math", "#{a} & #{b} \\\\", { args: "{#{cc}}", math: true }),
  E("abstract", "Abstract", "#{}", { boost: 8 }),
  E("quote", "Short quotation, set in", "#{}", { boost: 8 }),
  E("quotation", "Longer quotation, set in", "#{}"),
  E("center", "Centred", "#{}", { boost: 5 }),
  E("flushleft", "Left aligned", "#{}"),
  E("flushright", "Right aligned", "#{}"),
  E("verbatim", "Text exactly as typed", "#{}"),
  E("lstlisting", "Program code", "#{}", { args: "[language=#{Python}]", pkg: "listings" }),
  E("minipage", "A box of its own width", "#{}", { args: "{#{0.48}\\linewidth}" }),
  E("multicols", "Several columns", "#{}", { args: "{#{2}}", pkg: "multicol" }),
  E("theorem", "Theorem", "#{}", { theorem: "Theorem" }),
  E("lemma", "Lemma", "#{}", { theorem: "Lemma" }),
  E("definition", "Definition", "#{}", { theorem: "Definition" }),
  E("proof", "Proof", "#{}", { pkg: "amsthm" }),
  E("tikzpicture", "Drawing with TikZ", "\\draw (0,0) -- (#{1},#{1});", { pkg: "tikz" }),
  E("frame", "Slide (beamer)", "#{}", { args: "{#{Title}}" }),
  E("columns", "Columns on a slide (beamer)", "\\begin{column}{0.5\\textwidth}\n  #{}\n\\end{column}\n\\begin{column}{0.5\\textwidth}\n  #{}\n\\end{column}"),
  E("block", "Box with a title (beamer)", "#{}", { args: "{#{Title}}" }),
  E("appendices", "Appendices", "#{}", { pkg: "appendix", args: "" }),
  E("thebibliography", "Bibliography written by hand", "\\bibitem{#{key}} #{Author, title, year.}", { args: "{99}" }),
];
export const ENV_BY_NAME = new Map(ENVIRONMENTS.map((e) => [e.name, e]));

export const PACKAGES = [
  ["amsmath", "Better equations: align, cases, matrices"], ["amssymb", "More math symbols, such as ℝ"], ["amsthm", "Theorems and proofs"],
  ["mathtools", "Additions to amsmath"], ["graphicx", "Pictures"], ["booktabs", "Good-looking table lines"], ["tabularx", "Tables as wide as the text"],
  ["longtable", "Tables over several pages"], ["multirow", "Cells across rows"], ["array", "More column types for tables"],
  ["hyperref", "Clickable links and references"], ["cleveref", "References that know their word: fig. 2"], ["url", "Web addresses that break well"],
  ["biblatex", "Citations and bibliography"], ["natbib", "Citations with author and year"], ["csquotes", "Quotation marks for the language"],
  ["babel", "Language of the document"], ["fontspec", "Fonts of the system"], ["fontenc", "Font encoding"], ["inputenc", "Input encoding"], ["microtype", "Finer spacing"],
  ["geometry", "Margins and paper size"], ["setspace", "Line spacing"], ["parskip", "Space instead of indents between paragraphs"],
  ["fancyhdr", "Headers and footers"], ["titlesec", "Look of the headings"], ["enumitem", "Look of the lists"], ["caption", "Look of the captions"],
  ["subcaption", "Figures side by side"], ["float", "Place figures exactly here with [H]"], ["wrapfig", "Text around a figure"], ["xcolor", "Colours"],
  ["siunitx", "Numbers with units"], ["listings", "Program code"], ["minted", "Highlighted program code"], ["algorithm2e", "Algorithms"], ["tikz", "Drawings"], ["pgfplots", "Charts"],
  ["todonotes", "Notes in the margin"], ["lipsum", "Placeholder text"], ["ulem", "Underlining and striking through"], ["soul", "Highlighting text"], ["multicol", "Several columns"],
  ["pdfpages", "Pages of other PDFs"], ["appendix", "Appendices"], ["glossaries", "Glossary and abbreviations"], ["acronym", "Abbreviations"], ["physics", "Shorthands for physics"], ["mhchem", "Chemical formulas"],
];
export const PACKAGE_INFO = new Map(PACKAGES);

export const CLASSES = [
  ["article", "Papers, essays, short reports"], ["report", "Reports and theses with chapters"], ["book", "Books"], ["letter", "Letters"],
  ["beamer", "Slides"], ["scrartcl", "Article in the European style (KOMA-Script)"], ["scrreprt", "Report in the European style (KOMA-Script)"],
  ["scrbook", "Book in the European style (KOMA-Script)"], ["scrlttr2", "Letter (KOMA-Script)"], ["memoir", "Books with many settings"],
  ["IEEEtran", "IEEE papers"], ["acmart", "ACM papers"], ["llncs", "Springer LNCS papers"], ["elsarticle", "Elsevier papers"], ["standalone", "One figure, cropped"],
];

// The package an unknown command or environment most likely needs, for quick fixes.
const MORE = { mathbb: "amssymb", mathfrak: "amssymb", text: "amsmath", dfrac: "amsmath", binom: "amsmath", boldsymbol: "amsmath", operatorname: "amsmath",
  overset: "amsmath", underset: "amsmath", intertext: "amsmath", iint: "amsmath", tag: "amsmath", notag: "amsmath", DeclareMathOperator: "amsmath",
  implies: "amsmath", iff: "amsmath", therefore: "amssymb", because: "amssymb", varnothing: "amssymb", lesssim: "amssymb", gtrsim: "amssymb", square: "amssymb",
  lvert: "amsmath", rvert: "amsmath", lVert: "amsmath", rVert: "amsmath", coloneqq: "mathtools", DeclarePairedDelimiter: "mathtools",
  subfigure: "subcaption", subcaption: "subcaption", captionof: "caption", rowcolor: "colortbl", cellcolor: "colortbl", columncolor: "colortbl", color: "xcolor", definecolor: "xcolor",
  geometry: "geometry", onehalfspacing: "setspace", doublespacing: "setspace", setstretch: "setspace", singlespacing: "setspace", pagestyle: "", fancyhead: "fancyhdr", fancyfoot: "fancyhdr", fancyhf: "fancyhdr", lhead: "fancyhdr", rhead: "fancyhdr",
  lstinline: "listings", lstset: "listings", mintinline: "minted", hl: "soul", st: "soul", uline: "ulem", tikz: "tikz", usetikzlibrary: "tikz", includepdf: "pdfpages", ce: "mhchem", si: "siunitx", unit: "siunitx",
  gls: "glossaries", ac: "acronym", FloatBarrier: "placeins", setlist: "enumitem", hypersetup: "hyperref", texorpdfstring: "hyperref", bm: "bm", url: "url",
  wrapfigure: "wrapfig", algorithm: "algorithm", algorithmic: "algpseudocode", axis: "pgfplots", singlespace: "setspace", tabulary: "tabulary", adjustbox: "adjustbox", landscape: "pdflscape", subequations: "amsmath", gathered: "amsmath", matrix: "amsmath", Bmatrix: "amsmath", smallmatrix: "amsmath", proof: "amsthm" };
export function packageFor(name) {
  if (name in MORE) return MORE[name] || null;
  return COMMAND_BY_NAME.get(name)?.pkg ?? ENV_BY_NAME.get(name)?.pkg ?? null;
}
// Packages that bring another one along.
export const PROVIDES = { mathtools: ["amsmath"], amssymb: ["amsfonts"], colortbl: ["array", "color"], pgfplots: ["tikz", "graphicx", "xcolor"], tikz: ["graphicx", "xcolor"],
  xcolor: ["color"], hyperref: ["url"], subcaption: ["caption"], physics: ["amsmath"], cleveref: [], beamer: ["graphicx", "amsmath", "amssymb", "amsthm", "hyperref", "xcolor", "url"],
  acmart: ["graphicx", "amsmath", "amssymb", "amsthm", "hyperref", "booktabs", "natbib", "xcolor", "url"], elsarticle: ["graphicx", "natbib"], scrartcl: [], todonotes: ["tikz", "xcolor", "graphicx"], algpseudocode: [] };
export function hasPackage(p, name) {
  const have = [...p.packages, p.docClass];
  return have.includes(name) || have.some((h) => PROVIDES[h]?.includes(name));
}

// What an empty document can start as. ‹…› is selected; the preambles suit LuaLaTeX, which reads
// Unicode and needs no input encoding.
const PREAMBLE = (cls, options, more = "") => `\\documentclass[${options}]{${cls}}

\\usepackage{amsmath, amssymb}
\\usepackage{graphicx}
\\usepackage{booktabs}
${more}\\usepackage{hyperref}
`;
export const STARTERS = [
  { id: "article", label: "Article", hint: "Papers, essays, homework", text: (w) => `${PREAMBLE("article", "11pt, a4paper", w.babel)}
\\title{‹${w.title}›}
\\author{${w.author}}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
${w.abstract}
\\end{abstract}

\\section{${w.introduction}}
\\label{sec:introduction}

${w.write}

\\end{document}
` },
  { id: "report", label: "Report or thesis", hint: "With chapters and a table of contents", text: (w) => `${PREAMBLE("report", "11pt, a4paper", w.babel)}
\\title{‹${w.title}›}
\\author{${w.author}}
\\date{\\today}

\\begin{document}
\\maketitle
\\tableofcontents

\\chapter{${w.introduction}}
\\label{ch:introduction}

${w.write}

\\section{${w.background}}

\\end{document}
` },
  { id: "slides", label: "Slides", hint: "Beamer", text: (w) => `\\documentclass[aspectratio=169]{beamer}
\\usetheme{metropolis}
${w.babel}
\\title{‹${w.title}›}
\\author{${w.author}}
\\date{\\today}

\\begin{document}

\\begin{frame}
  \\titlepage
\\end{frame}

\\begin{frame}{${w.introduction}}
  \\begin{itemize}
    \\item ${w.point}
  \\end{itemize}
\\end{frame}

\\end{document}
`.replace("\\usetheme{metropolis}\n", "") },
  { id: "letter", label: "Letter", hint: "", text: (w) => `\\documentclass[11pt, a4paper]{letter}
${w.babel}
\\signature{${w.author}}
\\address{${w.address}}

\\begin{document}
\\begin{letter}{‹${w.recipient}›}

\\opening{${w.opening}}

${w.write}

\\closing{${w.closing}}

\\end{letter}
\\end{document}
` },
];
