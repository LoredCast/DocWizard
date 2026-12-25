"""The files a new LaTeX project starts with (§9.4): main.tex, chapters where the document has some, and a
bibliography. The same choices as the editor's start for an empty document (web/app/editor/latex-data.js)."""

from __future__ import annotations

from .starters import Starter

STARTS = ("article", "report", "slides", "letter", "empty")

REFERENCES = """@book{doe2020,
  author    = {Doe, Jane},
  title     = {An Example Book},
  publisher = {Example Press},
  address   = {Berlin},
  year      = {2020},
}
"""

TEXT = {
    "en": {
        "babel": "", "title": "Untitled", "author": "Author", "introduction": "Introduction", "background": "Background",
        "conclusion": "Conclusion", "point": "First point", "recipient": "Recipient", "address": "Your address",
        "opening": "Dear Sir or Madam,", "closing": "Yours sincerely,", "write": "Write here.",
        "abstract": "One paragraph on the question, how you went about it and what you found.",
        "cite": "Write here. Cite sources like this~\\cite{doe2020} and add them to references.bib.",
        "chapters": "Each chapter is a file in chapters/. Add new ones here.",
    },
    "de": {
        "babel": "ngerman", "title": "Ohne Titel", "author": "Name", "introduction": "Einleitung", "background": "Grundlagen",
        "conclusion": "Fazit", "point": "Erster Punkt", "recipient": "Empfänger", "address": "Deine Adresse",
        "opening": "Sehr geehrte Damen und Herren,", "closing": "Mit freundlichen Grüßen", "write": "Schreib hier.",
        "abstract": "Ein Absatz zur Fragestellung, zum Vorgehen und zu den Ergebnissen.",
        "cite": "Schreib hier. Quellen zitierst du so~\\cite{doe2020}; trag sie in references.bib ein.",
        "chapters": "Jedes Kapitel ist eine Datei in chapters/. Neue hier eintragen.",
    },
    "fr": {
        "babel": "french", "title": "Sans titre", "author": "Nom", "introduction": "Introduction", "background": "Contexte",
        "conclusion": "Conclusion", "point": "Premier point", "recipient": "Destinataire", "address": "Votre adresse",
        "opening": "Madame, Monsieur,", "closing": "Cordialement,", "write": "Écrivez ici.",
        "abstract": "Un paragraphe sur la question, la démarche et les résultats.",
        "cite": "Écrivez ici. Citez vos sources ainsi~\\cite{doe2020} et ajoutez-les à references.bib.",
        "chapters": "Chaque chapitre est un fichier dans chapters/. Ajoutez les nouveaux ici.",
    },
    "es": {
        "babel": "spanish", "title": "Sin título", "author": "Nombre", "introduction": "Introducción",
        "background": "Antecedentes", "conclusion": "Conclusión", "point": "Primer punto", "recipient": "Destinatario",
        "address": "Tu dirección", "opening": "Estimados señores:", "closing": "Atentamente,", "write": "Escribe aquí.",
        "abstract": "Un párrafo sobre la pregunta, el procedimiento y los resultados.",
        "cite": "Escribe aquí. Cita las fuentes así~\\cite{doe2020} y añádelas a references.bib.",
        "chapters": "Cada capítulo es un archivo en chapters/. Añade los nuevos aquí.",
    },
}

_SPECIAL = {"\\": r"\textbackslash{}", "{": r"\{", "}": r"\}", "$": r"\$", "&": r"\&", "#": r"\#", "%": r"\%", "_": r"\_",
            "^": r"\textasciicircum{}", "~": r"\textasciitilde{}"}


def escape(text: str) -> str:
    """Plain text as LaTeX that prints it."""
    return "".join(_SPECIAL.get(c, c) for c in text)


def _preamble(cls: str, babel: str) -> str:
    return (f"\\documentclass[11pt, a4paper]{{{cls}}}\n"
            "\\usepackage[T1]{fontenc}\n"
            + (f"\\usepackage[{babel}]{{babel}}\n" if babel else "")
            + "\\usepackage{amsmath, amssymb}\n\\usepackage{graphicx}\n\\usepackage{booktabs}\n"
              "\\usepackage[hidelinks]{hyperref}\n")


def _title(s: dict, author: str) -> str:
    return f"\n\\title{{{s['title']}}}\n\\author{{{author}}}\n\\date{{\\today}}\n\n\\begin{{document}}\n"


_BIBLIOGRAPHY = "\\bibliographystyle{plain}\n\\bibliography{references}\n\n\\end{document}\n"


def for_start(start: str, ui_lang: str, author: str) -> Starter:
    """The files of one of STARTS, in the interface language where there is a text for it."""
    s = TEXT.get(ui_lang.split("-")[0].lower(), TEXT["en"])
    author = escape(author.strip()) or s["author"]
    babel = f"\\usepackage[{s['babel']}]{{babel}}\n" if s["babel"] else ""
    files: list[tuple[str, str]] = []
    if start == "report":
        chapters = [("01-introduction", s["introduction"], s["cite"]), ("02-background", s["background"], s["write"]),
                    ("03-conclusion", s["conclusion"], s["write"])]
        includes = "".join(f"\\include{{chapters/{name}}}\n" for name, _, _ in chapters)
        files = [("main.tex", _preamble("report", s["babel"]) + _title(s, author)
                  + f"\\maketitle\n\\tableofcontents\n\n% {s['chapters']}\n{includes}\n" + _BIBLIOGRAPHY)]
        files += [(f"chapters/{name}.tex", f"\\chapter{{{title}}}\n\\label{{ch:{name[3:]}}}\n\n{body}\n")
                  for name, title, body in chapters]
        files.append(("references.bib", REFERENCES))
    elif start == "slides":
        files = [("main.tex", "\\documentclass[aspectratio=169]{beamer}\n" + babel + _title(s, author)
                  + "\n\\begin{frame}\n  \\titlepage\n\\end{frame}\n\n"
                  + f"\\begin{{frame}}{{{s['introduction']}}}\n  \\begin{{itemize}}\n    \\item {s['point']}\n"
                    "  \\end{itemize}\n\\end{frame}\n\n\\end{document}\n")]
    elif start == "letter":
        files = [("main.tex", "\\documentclass[11pt, a4paper]{letter}\n\\usepackage[T1]{fontenc}\n" + babel
                  + f"\n\\signature{{{author}}}\n\\address{{{s['address']}}}\n\n\\begin{{document}}\n"
                  + f"\\begin{{letter}}{{{s['recipient']}}}\n\n\\opening{{{s['opening']}}}\n\n{s['write']}\n\n"
                  + f"\\closing{{{s['closing']}}}\n\n\\end{{letter}}\n\\end{{document}}\n")]
    elif start == "empty":
        files = [("main.tex", _preamble("article", s["babel"]) + "\n\\begin{document}\n\n\n\n\\end{document}\n")]
    else:
        files = [("main.tex", _preamble("article", s["babel"]) + _title(s, author)
                  + f"\\maketitle\n\n\\begin{{abstract}}\n{s['abstract']}\n\\end{{abstract}}\n\n"
                  + f"\\section{{{s['introduction']}}}\n\\label{{sec:introduction}}\n\n{s['cite']}\n\n" + _BIBLIOGRAPHY),
                 ("references.bib", REFERENCES)]
    return Starter("latex", files, build=["main.tex"])
