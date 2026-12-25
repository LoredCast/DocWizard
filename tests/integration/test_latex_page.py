"""LaTeX projects: how they start, and their web page (projects/latex_starters.py, render/latex_page.py)."""

import re

import pytest

from dokwizard.projects import latex_starters
from dokwizard.projects import service as svc

from tests.integration.test_render import HAS_LATEX, HAS_TYPST, _pandoc_ok, rapp, rclient  # noqa: F401

from tests.asgi_client import Client
from tests.integration.test_collab import connect, open_editor
from .test_starters import paths_of, text_of

PAPER = r"""\documentclass{article}
\usepackage{amsmath}
\newtheorem{satz}{Theorem}[section]
\title{\textbf{Waves}}
\author{Jane Doe}
\begin{document}
\maketitle
\section{Start}\label{sec:start}
% a hidden remark
See \eqref{eq:one}, Theorem~\ref{t:one} and Section~\ref{sec:end}, after \cite{doe2020}.
\begin{equation}\label{eq:one} a = b \end{equation}
\begin{satz}\label{t:one} It holds. \end{satz}
\input{parts/end}
\input{/etc/hostname}
\input{../../outside}
\bibliographystyle{plain}
\bibliography{references}
\end{document}
"""


async def create(client, start, **extra):
    client.csrf = (await client.get("/api/me")).json()["csrf"]
    r = await client.post("/api/projects", json={"name": start, "latex": start}, **extra)
    assert r.status == 201, r.text
    return r.json()


@pytest.mark.parametrize("start", latex_starters.STARTS)
async def test_a_latex_project_has_no_markdown(app, client, start):
    made = await create(client, start)
    assert made["mainPath"] == "main.tex"
    paths = await paths_of(app, made["id"])
    assert not [p for p in paths if p.endswith(".md")]
    project = (await client.get(f"/api/projects/{made['id']}")).json()
    assert project["buildInputs"] == ["main.tex"]
    text = await text_of(app, made["mainDocument"])
    assert text.startswith("\\documentclass") and text.rstrip().endswith("\\end{document}")
    # What it includes is there.
    for name in re.findall(r"\\include\{([^}]*)\}", text):
        assert f"{name}.tex" in paths
    assert ("\\bibliography{references}" in text) == ("references.bib" in paths)


async def test_latex_starts_speak_the_language_and_escape_names(app, client):
    made = await create(client, "article", headers={"Accept-Language": "de"})
    text = await text_of(app, made["mainDocument"])
    assert "[ngerman]{babel}" in text and "\\section{Einleitung}" in text
    plan = latex_starters.for_start("letter", "en", "A & B_{c}")
    assert "\\signature{A \\& B\\_\\{c\\}}" in plan.files[0][1]


async def test_new_documents_follow_the_project(app, client):
    latex = await create(client, "article")
    r = await client.post(f"/p/{latex['id']}", form={"action": "new-document", "path": "methods"})
    assert r.status in (302, 303) and r.header("location").endswith("/methods.tex")
    assert await app.db.read(lambda c: svc.writes_latex(c, latex["id"]))
    client.csrf = (await client.get("/api/me")).json()["csrf"]
    other = (await client.post("/api/projects", json={"name": "Notes"})).json()
    assert not await app.db.read(lambda c: svc.writes_latex(c, other["id"]))
    r = await client.post("/api/projects", json={"name": "x", "latex": "poster"})
    assert r.status == 400


@pytest.mark.skipif(not _pandoc_ok(), reason="needs pandoc")
async def test_the_web_page_of_a_paper(rapp, rclient):  # noqa: F811
    made = await create(rclient, "article")
    pid = made["id"]
    for path, text in (("paper.tex", PAPER), ("parts/end.tex", "\\section{End}\\label{sec:end}\nDone.\n")):
        r = await rclient.post(f"/api/projects/{pid}/documents", json={"path": path, "text": text})
        assert r.status == 201, r.text
        if path == "paper.tex":
            doc = r.json()["id"]
    r = await rclient.request("PATCH", f"/api/projects/{pid}", json={"buildInputs": ["paper.tex"]})
    assert r.status == 200, r.text
    snap = await open_editor(rclient, pid, "paper.tex")
    ws = await connect(rapp, rclient, snap)
    await ws.send({"t": "render", "doc": doc, "version": snap["version"], "target": "html"})
    msg = await ws.recv_until("rendered", timeout=60)
    assert msg["status"] == "ok", msg
    page = await Client(rapp, origin=rapp.cfg.preview_origin).get(msg["url"][len(rapp.cfg.preview_origin):])
    html = page.text
    plain = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", html))
    assert "Theorem 1.1" in plain and "Section 2" in plain and "(1)" in plain
    assert "References" in plain and "Doe" in plain
    assert "hidden remark" not in html and "Done." in plain
    # Nothing from outside the project.
    try:
        hostname = open("/etc/hostname").read().strip()
    except OSError:
        hostname = ""
    assert not hostname or hostname not in plain


DRAWN = r"""\documentclass{article}
\usepackage{tikz}
\title{Blind Waves}
\author{Jane Doe}
\begin{document}
\maketitle
\section{Start}
\begin{figure}
\centering
\begin{tikzpicture}\draw (0,0) circle (1);\end{tikzpicture}
\caption{A circle}
\end{figure}
\end{document}
"""


@pytest.mark.skipif(not (_pandoc_ok() and HAS_LATEX and HAS_TYPST), reason="needs pandoc, typst and latexmk")
async def test_publishing_a_latex_document(rapp, rclient):  # noqa: F811
    made = await create(rclient, "article")
    r = await rclient.post(f"/api/projects/{made['id']}/documents", json={"path": "blind.tex", "text": DRAWN})
    doc = r.json()["id"]
    await rclient.request("PATCH", f"/api/projects/{made['id']}", json={"buildInputs": ["blind.tex"]})
    readers = Client(rapp, origin=rapp.cfg.server.publish_url)
    for blind in (False, True):
        r = await rclient.request("PUT", f"/api/documents/{doc}/publication",
                                  json={"slug": "waves", "visibility": "public", "withPdf": True, "anonymize": blind})
        assert r.status == 200 and r.json()["publication"]["status"] == "ok", r.text
        page = await readers.get("/waves/")
        assert page.status == 200 and "Blind Waves" in page.text and "A circle" in page.text
        assert ("Jane Doe" in page.text) is not blind
        assert "data:image/svg+xml" in page.text  # the drawing, made by LaTeX
        pdf = await readers.get("/waves/document.pdf")
        assert pdf.status == 200 and pdf.body.startswith(b"%PDF")


@pytest.mark.skipif(not HAS_LATEX, reason="needs latexmk")
async def test_an_empty_document_says_so(rapp, rclient):  # noqa: F811
    made = await create(rclient, "empty")
    project = dict(await rapp.db.fetchone("SELECT * FROM projects WHERE id = ?", (made["id"],)))
    res = await rapp.renderer.render(project, "pdf-latex", doc_path="main.tex")
    assert res.status == "error"
    assert [d["message"] for d in res.diagnostics if d["severity"] == "error"] == ["No pages of output."]
