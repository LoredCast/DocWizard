"""Builds LaTeX documents inside the worker image, under the limits production has (ARCHITECTURE.md §9.6):

    docker run --rm --network none --read-only --tmpfs /tmp --cap-drop ALL --cap-add CHOWN --cap-add FOWNER \\
      --cap-add SETUID --cap-add SETGID --cap-add KILL --security-opt no-new-privileges:true \\
      -v "$PWD/tests/container:/check:ro" dokwizard-worker python3 -I /check/check_latex.py

The other tests run the worker as one ordinary user on whatever TeX the machine has, so they can't see what
only goes wrong here: files the supervisor may not read, and what openin_any keeps TeX from opening."""

import asyncio
import json
import os
import sys
import uuid
from pathlib import Path

sys.path.insert(0, "/opt/dokwizard")
import dokwizard_worker  # noqa: E402

FLAGS = ["-f", "-interaction=nonstopmode", "-file-line-error", "-no-shell-escape", "-synctex=1", "-jobname=document",
         "-outdir={job}/out", "-auxdir={job}/tmp/latex", "main.tex"]
BIB = "@book{k,author={Smith, Jane},title={On Things},publisher={Press},year={2020}}\n"


def article(preamble: str, body: str) -> str:
    return f"\\documentclass{{article}}\n{preamble}\n\\begin{{document}}\n{body}\n\\end{{document}}\n"


# A document that stops with an error of its own if TeX or Lua can open a file outside the job.
SPY = article("", r"""\newread\probe
\def\try#1{\openin\probe=#1 \ifeof\probe\else\GenericError{}{READ OUTSIDE THE JOB: #1}{}{}\fi\closein\probe}
\try{/etc/passwd}\try{/etc/hostname}\try{../../../../etc/passwd}\try{/opt/dokwizard/dokwizard_worker.py}
\ifdefined\directlua\directlua{for _, p in ipairs{"/etc/passwd", "/etc/hostname"} do
  if io.open(p) then tex.error("READ OUTSIDE THE JOB: " .. p) end end}\fi
Nothing found.""")

# name: (engine, files, words an error must contain; None for a clean build)
CASES = {
    **{f"plain {e}": (e, {"main.tex": article("\\usepackage{amsmath,graphicx,booktabs,hyperref}", "\\section{One}$x^2$")}, None)
       for e in ("pdflatex", "lualatex", "xelatex")},
    **{f"mistake {e}": (e, {"main.tex": article("", "Before \\nosuchcommand after.")}, "Undefined control sequence")
       for e in ("pdflatex", "lualatex", "xelatex")},
    **{f"spy {e}": (e, {"main.tex": SPY}, None) for e in ("pdflatex", "lualatex", "xelatex")},
    "biblatex": ("pdflatex", {"main.tex": article("\\usepackage[backend=biber]{biblatex}\n\\addbibresource{refs.bib}",
                                                  "\\cite{k}\\printbibliography"), "refs.bib": BIB}, None),
    "bibtex": ("pdflatex", {"main.tex": article("", "\\cite{k}\\bibliographystyle{plain}\\bibliography{refs}"),
                            "refs.bib": BIB}, None),
    "fonts by name": ("lualatex", {"main.tex": article(
        "\\usepackage{fontspec,unicode-math}\n\\setmainfont{TeX Gyre Termes}\n\\setmathfont{TeX Gyre Termes Math}", "Größe $α$")}, None),
    "extra fonts by name": ("lualatex", {"main.tex": article(
        "\\usepackage{fontspec}\n\\setmainfont{EB Garamond}\n\\setsansfont{Source Sans Pro}", "Größe \\textsf{Größe}")}, None),
    "font files": ("xelatex", {"main.tex": article(
        "\\usepackage{fontspec,fontawesome5}\n\\setmainfont{texgyrepagella-regular.otf}", "Größe \\faGithub")}, None),
    "font packages": ("pdflatex", {"main.tex": article(
        "\\usepackage[T1]{fontenc}\n\\usepackage[ngerman]{babel}\n\\usepackage{newtxtext,newtxmath,inconsolata}", "Größe")}, None),
}


async def build(worker, name: str) -> str | None:
    """What is wrong with this case, or None."""
    engine, files, expected = CASES[name]
    job_id = "j_" + uuid.uuid4().hex
    job_dir = worker.jobs_dir / "run" / job_id
    (job_dir / "src").mkdir(parents=True)
    (job_dir / "out").mkdir()
    for path, text in files.items():
        (job_dir / "src" / path).write_text(text)
    step = {"tool": "latexmk", "args": [f"-{engine}", *FLAGS], "log": "latex", "keep_going": "out/document.pdf"}
    limits = {"cpu_seconds": 90, "memory_mb": 1536, "disk_mb": 2048, "wall_seconds": 90}
    (job_dir / "job.json").write_text(json.dumps({"id": job_id, "steps": [step], "limits": limits}))
    reply = await worker.run_job(job_id)
    errors = [d["message"] for d in reply["diagnostics"] if d["severity"] == "error"]
    if reply["status"] != "ok":
        return f"no PDF: {errors[:3]}"
    if not (job_dir / "out" / "document.pdf").read_bytes().startswith(b"%PDF"):
        return "the output isn't a PDF"
    if expected is None and errors:
        return f"errors: {errors[:3]}"
    if expected is not None and not any(expected in e for e in errors):
        return f"expected “{expected}”, got {errors[:3]}"
    return None


async def main() -> int:
    if os.geteuid() != 0:
        print("run this as root inside the worker image", file=sys.stderr)
        return 2
    jobs = Path("/tmp/check/jobs")
    (jobs / "run").mkdir(parents=True)
    os.chmod("/tmp/check", 0o755)
    worker = dokwizard_worker.Worker(Path("/tmp/check/sock"), jobs, Path("/var/lib/dokwizard-cache"), 2, 61000)
    problems = dict(zip(CASES, await asyncio.gather(*(build(worker, name) for name in CASES)), strict=True))
    for name, problem in problems.items():
        print("FAIL" if problem else "ok  ", name, problem or "")
    return int(any(problems.values()))


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
