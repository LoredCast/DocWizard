"""LaTeX documents as web pages (ARCHITECTURE.md §9.5).

pandoc reads LaTeX, but one file at a time, without packages and without numbers. ``prepare`` puts the
root document and what it includes into one file pandoc reads well, and collects what filters/latexpage.lua
needs to number headings, figures and equations and to resolve references. Drawings (TikZ, algorithms) can
only be made by LaTeX: they go into a document of their own, one drawing per page, which is built once and
kept until a drawing changes.
"""

from __future__ import annotations

import json
import posixpath
import re
from dataclasses import dataclass

from .jobs import LATEX_PAGE as PAGE
from .jobs import LATEX_PAGE_META as PAGE_META
from .jobs import ProjectSnapshot

PICTURES = "_dokwizard_pictures.tex"
PICTURES_PDF = "_dokwizard_pictures.pdf"
MAX_DEPTH = 12
MAX_SIZE = 4_000_000  # of the document with everything it includes
MAX_PICTURES = 100
IMAGES = (".png", ".jpg", ".jpeg", ".svg", ".gif", ".webp", ".pdf")

CHAPTER_CLASSES = {"report", "book", "scrreprt", "scrbook", "memoir", "extreport", "extbook"}
# Environments only LaTeX can draw.
DRAWN = ("tikzpicture", "tikzcd", "pgfpicture", "circuitikz", "forest", "picture", "algorithm", "algorithm2e",
         "algorithmic", "prooftree", "feynman")
LANGUAGES = {
    "ngerman": "de-DE", "german": "de-DE", "austrian": "de-AT", "naustrian": "de-AT", "swissgerman": "de-CH",
    "nswissgerman": "de-CH", "english": "en-US", "american": "en-US", "usenglish": "en-US", "british": "en-GB",
    "ukenglish": "en-GB", "australian": "en-AU", "canadian": "en-CA", "french": "fr-FR", "spanish": "es-ES",
    "italian": "it-IT", "portuguese": "pt-PT", "brazilian": "pt-BR", "brazil": "pt-BR", "dutch": "nl-NL",
    "polish": "pl-PL", "czech": "cs-CZ", "swedish": "sv-SE", "danish": "da-DK", "norsk": "nb-NO", "finnish": "fi-FI",
}
NUMERIC, AUTHOR_YEAR = "ieee.csl", "chicago-author-date.csl"
STYLES = {
    "apa": "apa.csl", "apalike": "apa.csl", "apacite": "apa.csl", "mla": "modern-language-association.csl",
    "acm": "association-for-computing-machinery.csl", "acm-reference-format": "association-for-computing-machinery.csl",
    "apsrev": "american-physics-society.csl", "apsrev4-1": "american-physics-society.csl",
    "apsrev4-2": "american-physics-society.csl", "phys": "american-physics-society.csl",
    "elsarticle-num": "elsevier-with-titles.csl", "elsarticle-harv": "elsevier-harvard.csl",
    "splncs04": "springer-lecture-notes-in-computer-science.csl", "agsm": "harvard-cite-them-right.csl",
    "plainnat": AUTHOR_YEAR, "abbrvnat": AUTHOR_YEAR, "unsrtnat": AUTHOR_YEAR, "chicago": AUTHOR_YEAR,
    "authoryear": AUTHOR_YEAR, "authoryear-comp": AUTHOR_YEAR, "authoryear-ibid": AUTHOR_YEAR, "alphadin": "din-1505-2.csl",
    "plaindin": "din-1505-2.csl",
}
COLORS = {
    "black": "000000", "white": "ffffff", "red": "ff0000", "green": "00ff00", "blue": "0000ff", "cyan": "00ffff",
    "magenta": "ff00ff", "yellow": "ffff00", "gray": "808080", "grey": "808080", "darkgray": "404040",
    "lightgray": "bfbfbf", "brown": "bf8040", "lime": "bfff00", "olive": "808000", "orange": "ff8000", "pink": "ffbfbf",
    "purple": "bf0040", "teal": "008080", "violet": "800080",
}

_TOKENS = re.compile(
    r"(?P<block>\\begin\s*\{(?P<env>verbatim\*?|Verbatim|lstlisting|minted)\}.*?\\end\s*\{(?P=env)\})"
    r"|(?P<drop>\\begin\s*\{comment\}.*?\\end\s*\{comment\})"
    r"|(?P<verb>\\(?:verb\*?|lstinline(?:\[[^\]]*\])?)(?P<mark>[^A-Za-z0-9\s*{\[])[^\n]*?(?P=mark))"
    r"|(?P<escaped>\\.)|(?P<comment>%[^\n]*(?:\n[ \t]*)?)", re.S)
_KEPT = re.compile("\x00(\\d+)\x00")
_INCLUDE = re.compile(r"\\(input|include|subfile|import|subimport)\s*\{([^{}]*)\}(?:\s*\{([^{}]*)\})?")
_GRAPHICS = re.compile(r"\\includegraphics\s*(\*?)\s*(\[[^\]]*\])?\s*\{([^{}]*)\}")
_BEGIN = re.compile(r"\\begin\s*\{document\}")
_END = re.compile(r"\\end\s*\{document\}")


@dataclass
class Page:
    snap: ProjectSnapshot
    pictures: ProjectSnapshot | None  # the project with the document of drawings, when there are any


def braced(text: str, at: int) -> tuple[str, int] | None:
    """The contents of the {…} that starts at *at* (after spaces), and where it ends."""
    while at < len(text) and text[at] in " \t\n":
        at += 1
    if at >= len(text) or text[at] != "{":
        return None
    depth, i = 0, at
    while i < len(text):
        c = text[i]
        if c == "\\":
            i += 2
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if not depth:
                return text[at + 1:i], i + 1
        i += 1
    return None


def argument(text: str, command: str) -> str | None:
    """The {…} of the last \\command[…]{…} in *text*."""
    found = None
    for m in re.finditer(r"\\" + command + r"(?![A-Za-z])\s*(?:\[[^\]]*\])?", text):
        arg = braced(text, m.end())
        if arg:
            found = arg[0]
    return found


class _Source:
    """The document's text without comments, with verbatim text set aside so nothing below changes it."""

    def __init__(self, snap: ProjectSnapshot):
        self.snap = snap
        self.kept: list[str] = []
        self.size = 0

    def clean(self, text: str) -> str:
        def token(m: re.Match) -> str:
            if m["comment"] is not None or m["drop"] is not None:
                return ""
            if m["escaped"] is not None:
                return m[0]
            self.kept.append(m[0])
            return f"\x00{len(self.kept) - 1}\x00"

        return _TOKENS.sub(token, text.replace("\x00", ""))

    def restore(self, text: str) -> str:
        return _KEPT.sub(lambda m: self.kept[int(m[1])], text)

    def find(self, name: str, folder: str = "") -> str | None:
        name = name.strip().strip('"')
        for base in dict.fromkeys((folder, "")):
            path = posixpath.normpath(posixpath.join(base, name))
            for candidate in (path, path + ".tex"):
                if candidate in self.snap.texts and not candidate.startswith(".."):
                    return candidate
        return None

    def flatten(self, path: str, depth: int = 0) -> str:
        text = self.clean(self.snap.texts[path])
        self.size += len(text)
        if self.size > MAX_SIZE or depth > MAX_DEPTH:
            return ""
        if depth and _BEGIN.search(text):  # subfiles are documents of their own
            text = _END.split(_BEGIN.split(text, maxsplit=1)[1], maxsplit=1)[0]

        def include(m: re.Match) -> str:
            command, first, second = m[1], m[2], m[3]
            if command in ("import", "subimport"):
                target = self.find(posixpath.join(first, second or ""), posixpath.dirname(path))
                rest = ""
            else:
                target = self.find(first, posixpath.dirname(path) if command == "subfile" else "")
                rest = "{" + second + "}" if second is not None else ""
            if target is None:
                return rest
            body = self.flatten(target, depth + 1)
            return ("\n\n" + body + "\n\n" if command != "input" else body) + rest

        return _INCLUDE.sub(include, text)


def color(expression: str, known: dict[str, str]) -> str | None:
    """An xcolor expression (accent, blue!40!black) as hex digits."""
    parts = expression.strip().split("!")
    first = known.get(parts[0].strip())
    if first is None:
        return None
    rgb = [int(first[i:i + 2], 16) for i in (0, 2, 4)]
    for i in range(1, len(parts), 2):
        try:
            share = min(100.0, max(0.0, float(parts[i]))) / 100
        except ValueError:
            return None
        other = known.get(parts[i + 1].strip()) if i + 1 < len(parts) else "ffffff"
        if other is None:
            return None
        rgb = [share * a + (1 - share) * int(other[2 * k:2 * k + 2], 16) for k, a in enumerate(rgb)]
    return "".join(f"{round(c):02x}" for c in rgb)


def _spec(model: str, spec: str) -> str | None:
    if model == "HTML":
        return spec.strip().lower() if re.fullmatch(r"\s*[0-9A-Fa-f]{6}\s*", spec) else None
    try:
        v = [float(x) for x in spec.split(",")]
    except ValueError:
        return None
    if model == "RGB" and len(v) == 3:
        v = [x / 255 for x in v]
    elif model == "gray" and len(v) == 1:
        v = v * 3
    elif model == "cmyk" and len(v) == 4:
        v = [(1 - x) * (1 - v[3]) for x in v[:3]]
    elif model != "rgb" or len(v) != 3:
        return None
    return "".join(f"{round(255 * min(1.0, max(0.0, x))):02x}" for x in v)


def colors(text: str) -> dict[str, str]:
    known = dict(COLORS)
    for m in re.finditer(r"\\(definecolor|providecolor|colorlet)\s*\{([^{}]*)\}\s*\{([^{}]*)\}(?:\s*\{([^{}]*)\})?", text):
        value = color(m[3], known) if m[1] == "colorlet" else _spec(m[3].strip(), m[4] or "")
        if value:
            known[m[2].strip()] = value
    return known


def language(preamble: str) -> str | None:
    """The document's main language, from babel or polyglossia."""
    m = re.search(r"\\set(?:default|main)language\s*(?:\[[^\]]*\])?\s*\{(\w+)\}", preamble)
    if m:
        return LANGUAGES.get(m[1].lower())
    options: list[str] = []
    for m in re.finditer(r"\\documentclass\s*\[([^\]]*)\]", preamble):
        options += m[1].split(",")
    if not re.search(r"\\usepackage\s*(\[[^\]]*\])?\s*\{[^}]*babel[^}]*\}", preamble):
        return None
    for m in re.finditer(r"\\usepackage\s*\[([^\]]*)\]\s*\{[^}]*babel[^}]*\}", preamble):
        options += m[1].split(",")
    found = None
    for option in options:
        name = option.strip().lower()
        if name.startswith("main="):
            return LANGUAGES.get(name[5:])
        found = LANGUAGES.get(name, found)
    return found


def citation_style(text: str) -> str:
    """The bundled citation style closest to the one the document uses."""
    m = re.search(r"\\usepackage\s*(?:\[([^\]]*)\])?\s*\{[^}]*\bbiblatex(?:-chicago)?\b[^}]*\}", text)
    if m:
        style = re.search(r"\b(?:citestyle|style)\s*=\s*\{?([\w-]+)", m[1] or "")
        name = style[1].lower() if style else "numeric"
        return STYLES.get(name, AUTHOR_YEAR if name.startswith("author") else NUMERIC)
    name = (argument(text, "bibliographystyle") or "plain").strip().lower()
    natbib = re.search(r"\\usepackage\s*(?:\[([^\]]*)\])?\s*\{[^}]*\bnatbib\b[^}]*\}", text)
    if natbib and re.search(r"\b(numbers|super)\b", natbib[1] or ""):
        return NUMERIC
    return STYLES.get(name, AUTHOR_YEAR if natbib and name.endswith("nat") else NUMERIC)


def _within(text: str) -> dict[str, str]:
    out = {}
    for m in re.finditer(r"\\(?:numberwithin|counterwithin\*?)\s*\{(\w+)\}\s*\{(\w+)\}", text):
        out[m[1]] = m[2]
    return out


def _theorems(preamble: str) -> dict[str, str]:
    """What each \\newtheorem is numbered by: "section", "=theorem" for one it counts with, or ""."""
    out = {}
    for m in re.finditer(r"\\newtheorem\s*\{([^{}]*)\}\s*(?:\[([^\]]*)\])?\s*\{[^{}]*\}\s*(?:\[([^\]]*)\])?", preamble):
        out[m[1].strip()] = f"={m[2].strip()}" if m[2] else (m[3] or "").strip()
    return out


def _environment(text: str, start: int, name: str) -> int | None:
    """Where the environment *name* that begins at *start* ends, with others of its name inside it."""
    depth = 0
    for m in re.compile(r"\\(begin|end)\s*\{" + re.escape(name) + r"\}").finditer(text, start):
        depth += 1 if m[1] == "begin" else -1
        if not depth:
            return m.end()
    return None


_DRAWN = re.compile(r"\\begin\s*\{(" + "|".join(DRAWN) + r")(\*?)\}")
# Set in the text, but the drawings after them depend on them.
_SETUP = re.compile(r"\\(tikzset|pgfplotsset|usetikzlibrary|usepgfplotslibrary|definecolor|colorlet|newcommand|renewcommand"
                    r"|providecommand|tikzstyle|def|sisetup|ctikzset|pgfmathsetmacro)(?![A-Za-z])")


def _take_pictures(body: str) -> tuple[str, list[str], dict[str, str]]:
    """The text with an image in place of each drawing, the drawings, and the numbers of labelled algorithms."""
    out, parts, labels = [], [], {}
    pos = count = algorithms = 0
    setups = [(m.start(), m) for m in _SETUP.finditer(body)]
    for m in _DRAWN.finditer(body):
        if m.start() < pos:
            continue
        end = _environment(body, m.start(), m[1] + m[2])
        if end is None or count >= MAX_PICTURES:
            break
        for start, s in setups:
            if pos <= start < m.start():
                stop = s.end()
                while (arg := braced(body, stop)) or (option := re.compile(r"\s*(\[[^\]]*\]|\\\w+|=)").match(body, stop)):
                    stop = arg[1] if arg else option.end()
                parts.append(body[start:stop])
        count += 1
        code = body[m.start():end]
        if m[1].startswith("algorithm") and m[1] != "algorithmic":
            algorithms += 1
            for label in re.findall(r"\\label\s*\{([^{}]*)\}", code):
                labels[label] = str(algorithms)
            code = re.sub(r"(\\begin\s*\{algorithm(?:2e)?\*?\})\s*\[[^\]]*\]", r"\1", code)
            parts.append("\\dwfloat{" + code.replace("\\begin{algorithm}", "\\begin{algorithm}[H]", 1) + "}")
        else:
            parts.append("\\dwpicture{" + code + "}")
        out += [body[pos:m.start()], f"\\includegraphics{{dw-picture-{count}}}"]
        pos = end
    out.append(body[pos:])
    return "".join(out), parts, labels


# Each drawing on a page of its size. \\dwpicture takes its argument as a box, so any drawing works.
_SHIPOUT = r"""
\makeatletter
\newsavebox\dwbox
\newcommand\dwship{%
  \begingroup
  \dimen0=\dimexpr\ht\dwbox+\dp\dwbox+4pt\relax \dimen2=\dimexpr\wd\dwbox+4pt\relax
  \ifdim\dimen0<5pt \dimen0=5pt\fi \ifdim\dimen2<5pt \dimen2=5pt\fi
  \ifdefined\pagewidth \global\pagewidth=\dimen2 \global\pageheight=\dimen0
  \else \global\pdfpagewidth=\dimen2 \global\pdfpageheight=\dimen0 \fi
  \global\hoffset=\dimexpr-1in+2pt\relax \global\voffset=\dimexpr-1in+2pt\relax
  \shipout\vbox{\box\dwbox}\endgroup}
\newenvironment{dwdraw}{\begin{lrbox}{\dwbox}}{\end{lrbox}\dwship}
\newenvironment{dwfloat}{\begin{lrbox}{\dwbox}\begin{minipage}{\textwidth}}{\end{minipage}\end{lrbox}\dwship}
\makeatother
"""


def _pictures_document(preamble: str, parts: list[str]) -> str:
    lines = []
    for part in parts:
        for name, env in (("\\dwpicture{", "dwdraw"), ("\\dwfloat{", "dwfloat")):
            if part.startswith(name):
                part = f"\\begin{{{env}}}\n{part[len(name):-1]}\n\\end{{{env}}}"
                break
        lines.append(part)
    floats = "\\usepackage{float}\n" if any("[H]" in p for p in parts) else ""
    return preamble + "\n" + floats + _SHIPOUT + "\\begin{document}\n" + "\n".join(lines) + "\n\\end{document}\n"


def _bibitems(body: str) -> tuple[str, list[str]]:
    """thebibliography as numbered paragraphs, and its keys in order."""
    keys: list[str] = []

    def items(m: re.Match) -> str:
        out = ["\\begin{dwbibitems}"]
        for part in re.split(r"\\bibitem(?![A-Za-z])", m[1])[1:]:
            part = re.sub(r"^\s*\[[^\]]*\]", "", part)
            arg = braced(part, 0)
            if arg:
                keys.append(arg[0].strip())
                out.append(f"\\begin{{dwbibitem}}\n{part[arg[1]:].strip()}\n\\end{{dwbibitem}}")
        return "\n".join([*out, "\\end{dwbibitems}"])

    body = re.sub(r"\\begin\s*\{thebibliography\}\s*\{[^{}]*\}(.*?)\\end\s*\{thebibliography\}", items, body, flags=re.S)
    return body, keys


def _images(body: str, preamble: str, snap: ProjectSnapshot) -> str:
    """Image paths as they are in the project: graphicspath and the missing endings filled in."""
    folders = [""] + [f.strip() for f in re.findall(r"\{([^{}]*)\}", argument(preamble + body, "graphicspath") or "")]
    names = {p for p in (*snap.assets, *snap.texts)}

    def image(m: re.Match) -> str:
        name = m[3].strip().strip('"')
        if name.startswith("dw-picture-"):
            return m[0]
        for folder in folders:
            path = posixpath.normpath(posixpath.join(folder, name))
            for candidate in (path, *(path + ending for ending in IMAGES)):
                if candidate in names:
                    return f"\\includegraphics{m[2] or ''}{{{candidate}}}"
        return m[0]

    return _GRAPHICS.sub(image, body)


def prepare(snap: ProjectSnapshot, root: str) -> Page:
    """*snap* with the page's document and its metadata added, and the document of drawings."""
    source = _Source(snap)
    text = source.flatten(root)
    parts = _BEGIN.split(text, maxsplit=1)
    preamble, body = (parts[0], parts[1]) if len(parts) == 2 else ("", text)
    body = _END.split(body, maxsplit=1)[0]
    cls = re.search(r"\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}", preamble)
    body, drawings, labels = _take_pictures(body)
    body, keys = _bibitems(body)
    body = _images(body, preamble, snap)
    has_bib = bool(re.search(r"\\(bibliography|printbibliography)(?![A-Za-z])", body))
    for pattern, new in (
        (r"\\begin\s*\{multicols\}\s*\{[^{}]*\}(\s*\[[^\]]*\])?|\\end\s*\{multicols\}", ""),
        (r"\\begin\s*\{wrapfigure\}\s*(\[[^\]]*\])?\s*\{\w*\}\s*(\[[^\]]*\])?\s*\{[^{}]*\}", r"\\begin{figure}"),
        (r"\\begin\s*\{wraptable\}\s*(\[[^\]]*\])?\s*\{\w*\}\s*(\[[^\]]*\])?\s*\{[^{}]*\}", r"\\begin{table}"),
        (r"\\(begin|end)\s*\{(?:wrap|sideways)(figure|table)\*?\}", r"\\\1{\2}"),
        # pandoc drops these; the filter finds the link and fills in its text.
        (r"\\v?pageref\*?\s*\{([^{}]*)\}", r"\\hyperref[\1]{dwpageref}"),
        (r"\\nameref\*?\s*\{([^{}]*)\}", r"\\hyperref[\1]{dwnameref}"),
        (r"\\appendix(?![A-Za-z])", r"\n\n\\begin{dwappendix}\\end{dwappendix}\n\n"),
        (r"\\bibliography\s*(\{[^{}]*\})", r"\n\n\\bibliography\1\n\n\\begin{dwbibliography}\\end{dwbibliography}\n\n"),
        (r"\\printbibliography(?:\s*\[[^\]]*\])?", r"\n\n\\begin{dwbibliography}\\end{dwbibliography}\n\n"),
    ):
        body = re.sub(pattern, new, body)
    known = colors(preamble + body)
    used = set(re.findall(r"\\(?:textcolor|colorbox|color|cellcolor|rowcolor)\s*\{([^{}]*)\}", body))
    chapters = (cls is not None and cls[1].strip() in CHAPTER_CLASSES) or "\\chapter" in body
    meta = {
        "dw-latex": {
            "chapters": chapters,
            "parts": bool(re.search(r"\\part\*?\s*[\[{]", body)),
            "within": _within(preamble),
            "theorems": _theorems(preamble),
            "colors": {name: value for name in sorted(used) if (value := color(name, known))},
            "labels": labels,
            "bibitems": {key: str(n) for n, key in enumerate(keys, 1)},
            "toc": "\\tableofcontents" in body,
        },
        "csl": citation_style(preamble + body),
        "link-citations": True,
    }
    lang = language(preamble)
    if lang:
        meta["lang"] = lang
    if not has_bib:
        meta["suppress-bibliography"] = True
    out = ProjectSnapshot(snap.project_id, dict(snap.texts), dict(snap.assets))
    out.texts[PAGE] = source.restore(f"{preamble}\n\\begin{{document}}\n{body}\n\\end{{document}}\n")
    out.texts[PAGE_META] = json.dumps(meta, ensure_ascii=False, sort_keys=True)
    pictures = None
    if any(p.startswith("\\dw") for p in drawings):
        # Only what the drawings can depend on: typing in the text must not build them again.
        texts = {p: t for p, t in snap.texts.items() if p.endswith((".sty", ".cls", ".tikz", ".csv", ".dat", ".txt", ".def"))}
        texts[PICTURES] = source.restore(_pictures_document(preamble, drawings))
        pictures = ProjectSnapshot(snap.project_id, texts, dict(snap.assets))
    return Page(out, pictures)


def metadata(snap: ProjectSnapshot, root: str) -> dict:
    """Title, authors, date and language as plain text, for a published page's "Cite this work"."""
    text = _Source(snap).flatten(root)
    preamble = _BEGIN.split(text, maxsplit=1)[0]
    authors = [plain(re.split(r"\\\\|\\thanks", a)[0]) for a in re.split(r"\\and\b", argument(text, "author") or "")]
    return {"title": plain(argument(text, "title") or ""), "authors": [a for a in authors if a],
            "date": plain(argument(text, "date") or ""), "lang": language(preamble)}


def plain(tex: str) -> str:
    """A title's words without its commands."""
    out, i = [], 0
    skip = {"color": 1, "textcolor": 1, "thanks": 1, "footnote": 1, "vspace": 1, "hspace": 1, "fontsize": 2, "label": 1}
    accents = {'"': "\u0308", "'": "\u0301", "`": "\u0300", "^": "\u0302", "~": "\u0303", "c": "\u0327", "=": "\u0304"}
    while i < len(tex):
        c = tex[i]
        if c == "\\":
            m = re.compile(r"\\([A-Za-z]+)\*?\s*|\\(.)", re.S).match(tex, i)
            if m is None:
                break
            i = m.end()
            name = m[1] or m[2]
            if name in accents and (arg := re.compile(r"\{?([A-Za-z])\}?").match(tex, i)) and (m[2] or tex[i] == "{"):
                out.append(arg[1] + accents[name])
                i = arg.end()
            elif m[1] in skip:
                for _ in range(skip[m[1]]):
                    arg = braced(tex, i)
                    i = arg[1] if arg else i
            elif m[1] in ("ss", "LaTeX", "TeX", "ae", "oe", "o"):
                out.append({"ss": "ß", "ae": "æ", "oe": "œ", "o": "ø"}.get(m[1], m[1]))
            elif m[2]:
                out.append(" " if name in "\\ ,;:!" else name)
            continue
        if c not in "{}$":
            out.append(" " if c == "~" else c)
        i += 1
    import unicodedata

    text = unicodedata.normalize("NFC", "".join(out)).replace("---", "—").replace("--", "–")
    return re.sub(r"\s+", " ", text.replace("``", "“").replace("''", "”")).strip()
