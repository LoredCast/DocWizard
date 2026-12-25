"""The pages of encrypted projects (§15.1). They hold no content: the browser asks for the sealed
data and opens it itself (web/app/encrypted/)."""

from __future__ import annotations

from ..api import browser_render
from ..encrypted import store
from ..http.request import Request, not_found
from ..http.response import Response


def register(app) -> None:
    def offered() -> None:
        if not app.cfg.security.encrypted_projects:
            raise not_found("This page doesn't exist.")

    async def project(req: Request) -> Response:
        offered()
        pid = req.param("project")
        await app.db.read(lambda c: store.require(c, req.user.id, pid))
        return app.page(req, "encrypted.html", view="project", project=pid)

    async def editor(req: Request) -> Response:
        offered()
        pid, fid = req.param("project"), req.param("file")
        row, _ = await app.db.read(lambda c: store.file_row(c, req.user.id, fid))
        if row["project_id"] != pid or row["kind"] != "text":
            raise not_found("This document doesn't exist.")
        return app.page(req, "encrypted_editor.html", project=pid, file=fid, browser_tex=browser_render.tex_installed())

    async def join(req: Request) -> Response:
        """An invitation. The project's key is in the address after #, which browsers never send."""
        offered()
        resp = app.page(req, "encrypted.html", view="join" if req.user else "login", project="")
        resp.set_header("referrer-policy", "no-referrer")
        return resp

    app.router.add("GET", "/e/join/{token}", join, auth=False)
    app.router.add("GET", "/e/{project}", project)
    app.router.add("GET", "/e/{project}/{file}", editor)
