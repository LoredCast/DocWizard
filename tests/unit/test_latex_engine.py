"""Which engine builds a LaTeX project (§9.5)."""

import pytest

from docwizard.render.jobs import latex_engine


@pytest.mark.parametrize("declared, texts, engine", [
    (None, {"main.tex": "\\documentclass{article}\n\\usepackage[utf8]{inputenc}\n"}, "pdflatex"),
    (None, None, "pdflatex"),
    ("xelatex", {"main.tex": "\\usepackage{inputenc}"}, "xelatex"),
    ("nonsense", {"main.tex": ""}, "pdflatex"),
    # What the packages need, also in a class or package of the project, wins over a layout's pdfLaTeX.
    (None, {"main.tex": "\\usepackage{graphicx, fontspec}"}, "lualatex"),
    ("pdflatex", {"main.tex": "x", "my.cls": "\\RequirePackage[no-math]{fontspec}"}, "lualatex"),
    (None, {"main.tex": "\\usepackage{xeCJK}"}, "xelatex"),
    (None, {"main.tex": "% \\usepackage{fontspec}"}, "pdflatex"),
    (None, {"main.tex": "x", "notes.md": "\\usepackage{fontspec}"}, "pdflatex"),
    # The document's own word comes first.
    ("lualatex", {"main.tex": "% !TeX program = xelatex\n"}, "xelatex"),
    (None, {"main.tex": "%!TEX TS-program = LuaLaTeX\n"}, "lualatex"),
    (None, {"main.tex": "% !TeX program = rm -rf\n"}, "pdflatex"),
])
def test_engine(declared, texts, engine):
    assert latex_engine(declared, "main.tex", texts) == engine
