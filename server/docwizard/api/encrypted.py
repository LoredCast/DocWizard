"""The API of encrypted projects (§15.1): stores and returns ciphertext for members.

Ids are made in the browser, because the encryption binds every piece to the project and file it
belongs to. What people see (names, paths, texts) is sealed; roles, sizes and times are not.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import secrets
import time

from ..encrypted import store
from ..http.request import HTTPError, Request, bad_request, not_found
from ..http.response import Response, json_response
from ..projects import files
from ..projects import service as svc
from ..render import jobs
from . import browser_render
from .projects import project_access

MAX_VAULT = 8_000
MAX_SNAPSHOT_FACTOR = 1.5  # base64 and padding on top of limits.max_document_bytes
INVITE_DAYS = (1, 7, 30)
VAULT_KEYS = {"v", "kdf", "salt", "passphrase", "recovery"}


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def register(app) -> None:
    cfg = app.cfg
    db = app.db

    def handler(fn):
        """Every route: only with an account, and only when the server offers encrypted projects."""
        async def run(req: Request) -> Response:
            if not cfg.security.encrypted_projects:
                raise not_found("This page doesn't exist.")
            resp = await fn(req)
            resp.set_header("cache-control", "no-store")
            return resp
        return run

    async def body_of(req: Request, limit: int = 1 << 20) -> dict:
        body = await req.json(limit)
        if not isinstance(body, dict):
            raise bad_request("Send a JSON object.")
        return body

    # -- the account's keys -------------------------------------------------------
    async def get_vault(req: Request) -> Response:
        row = await db.fetchone("SELECT sealed_json, revision FROM vaults WHERE user_id = ?", (req.user.id,))
        return json_response({"vault": json.loads(row["sealed_json"]) if row else None,
                              "revision": row["revision"] if row else 0})

    async def put_vault(req: Request) -> Response:
        """Create the vault (revision 0) or replace it, for a new passphrase or recovery code."""
        body = await body_of(req)
        vault, revision = body.get("vault"), body.get("revision")
        if not isinstance(vault, dict) or set(vault) != VAULT_KEYS or not isinstance(revision, int):
            raise bad_request("The vault isn't in the expected form.")
        for name in ("salt", "passphrase", "recovery"):
            store.sealed(vault[name], store.MAX_KEY, "The vault")
        text = json.dumps(vault)
        if len(text) > MAX_VAULT:
            raise bad_request("The vault isn't in the expected form.")
        uid, now = req.user.id, time.time()

        def work(c):
            if revision == 0:
                return c.execute("INSERT OR IGNORE INTO vaults(user_id, sealed_json, created_at, updated_at)"
                                 " VALUES (?, ?, ?, ?)", (uid, text, now, now)).rowcount
            return c.execute("UPDATE vaults SET sealed_json = ?, revision = revision + 1, updated_at = ?"
                             " WHERE user_id = ? AND revision = ?", (text, now, uid, revision)).rowcount

        if not await db.write(work):
            raise HTTPError(409, "conflict", "Your encryption keys were changed elsewhere. Reload the page.")
        await db.execute("INSERT INTO audit_log(actor, action) VALUES (?, ?)",
                         (f"user:{uid}", "vault.create" if revision == 0 else "vault.change"))
        return json_response({"revision": revision + 1})

    async def reset_vault(req: Request) -> Response:
        """Start over without passphrase and recovery code: what only this account could open is deleted."""
        uid = req.user.id
        if (await body_of(req)).get("confirm") != req.user.username:
            raise bad_request("Type your username to confirm.")

        def work(c):
            gone = [r[0] for r in c.execute("SELECT id FROM encrypted_projects WHERE owner_id = ?", (uid,))]
            c.execute("DELETE FROM encrypted_projects WHERE owner_id = ?", (uid,))
            c.execute("DELETE FROM encrypted_members WHERE user_id = ?", (uid,))
            c.execute("DELETE FROM vaults WHERE user_id = ?", (uid,))
            c.execute("INSERT INTO audit_log(actor, action, meta_json) VALUES (?, 'vault.reset', ?)",
                      (f"user:{uid}", json.dumps({"projects": len(gone)})))

        await db.write(work)
        app.quotas.forget(uid)
        return json_response({"ok": True})

    # -- projects -------------------------------------------------------------------
    async def list_all(req: Request) -> Response:
        return json_response({"projects": await db.read(lambda c: store.list_projects(c, req.user.id))})

    async def create(req: Request) -> Response:
        body = await body_of(req)
        pid = body.get("id")
        if not isinstance(pid, str) or not store.PROJECT_ID.match(pid):
            raise bad_request("The project's id isn't in the expected form.")
        meta = store.sealed(body.get("meta"), store.MAX_META)
        key = store.sealed(body.get("key"), store.MAX_KEY)
        uid, now = req.user.id, time.time()
        await store.check_space(app, uid, len(meta))

        def work(c):
            if c.execute("SELECT 1 FROM vaults WHERE user_id = ?", (uid,)).fetchone() is None:
                raise HTTPError(409, "no_vault", "Set a passphrase for encrypted projects first.")
            limit = cfg.limits.max_projects_per_user
            count = c.execute("SELECT COUNT(*) FROM encrypted_projects WHERE owner_id = ?", (uid,)).fetchone()[0]
            if limit > 0 and count + svc.count_owned_projects(c, uid) >= limit:
                raise HTTPError(413, "project_limit",
                                "You have reached the limit on the number of projects. Delete one to start another.")
            if not c.execute("INSERT OR IGNORE INTO encrypted_projects(id, owner_id, meta, created_at, updated_at)"
                             " VALUES (?, ?, ?, ?, ?)", (pid, uid, meta, now, now)).rowcount:
                raise HTTPError(409, "conflict", "This project exists already.")
            c.execute("INSERT INTO encrypted_members(project_id, user_id, role, sealed_key, joined_at)"
                      " VALUES (?, ?, 'owner', ?, ?)", (pid, uid, key, now))

        await db.write(work)
        return json_response({"id": pid}, 201)

    async def get_project(req: Request) -> Response:
        return json_response(await db.read(lambda c: store.project(c, req.user.id, req.param("id"))))

    async def patch_project(req: Request) -> Response:
        body = await body_of(req)
        pid, uid = req.param("id"), req.user.id
        meta, revision = store.sealed(body.get("meta"), store.MAX_META), body.get("revision")

        def work(c):
            store.require(c, uid, pid, "editor")
            done = c.execute("UPDATE encrypted_projects SET meta = ?, meta_revision = meta_revision + 1, updated_at = ?"
                             " WHERE id = ? AND meta_revision = ?", (meta, time.time(), pid, revision)).rowcount
            if not done:
                raise HTTPError(409, "conflict", "Someone else changed this just now. Reload the page.")

        await db.write(work)
        return json_response({"revision": revision + 1})

    async def delete_project(req: Request) -> Response:
        pid, uid = req.param("id"), req.user.id

        def work(c):
            store.require(c, uid, pid, "owner")
            ids = [r[0] for r in c.execute("SELECT id FROM encrypted_files WHERE project_id = ?", (pid,))]
            c.execute("DELETE FROM encrypted_projects WHERE id = ?", (pid,))
            return ids

        for file_id in await db.write(work):
            app.encrypted.close_file(file_id)
        app.quotas.forget(uid)
        return json_response({"ok": True})

    # -- files -----------------------------------------------------------------------
    async def create_file(req: Request) -> Response:
        """A text with its first snapshot, or a binary whose content follows with PUT …/content."""
        limit = int(cfg.limits.max_document_bytes * MAX_SNAPSHOT_FACTOR)
        body = await body_of(req, limit + 20_000)
        pid, uid, fid, kind = req.param("id"), req.user.id, body.get("id"), body.get("kind")
        if not isinstance(fid, str) or not store.FILE_ID.match(fid) or kind not in ("text", "binary"):
            raise bad_request("The file isn't in the expected form.")
        meta = store.sealed(body.get("meta"), store.MAX_META)
        data = store.sealed(body.get("data"), limit, "The document") if kind == "text" else None
        owner = await db.read(lambda c: (store.require(c, uid, pid, "editor"), store.owner_of(c, pid))[1])
        await store.check_space(app, owner, len(data or "") + len(meta))
        now = time.time()

        def work(c):
            store.require(c, uid, pid, "editor")
            most = cfg.limits.max_files_per_project
            if most > 0 and c.execute("SELECT COUNT(*) FROM encrypted_files WHERE project_id = ?",
                                      (pid,)).fetchone()[0] >= most:
                raise HTTPError(413, "file_limit", "This project has reached the limit on the number of files.")
            if not c.execute("INSERT OR IGNORE INTO encrypted_files(id, project_id, kind, meta, updated_at)"
                             " VALUES (?, ?, ?, ?, ?)", (fid, pid, kind, meta, now)).rowcount:
                raise HTTPError(409, "conflict", "This file exists already.")
            if data is not None:
                store.snapshot(c, fid, 0, data, req.user.display_name)
            store.touch(c, pid)

        await db.write(work)
        app.quotas.forget(owner)
        return json_response({"id": fid}, 201)

    async def put_content(req: Request) -> Response:
        data = await req.body(cfg.limits.max_upload_bytes + 1000)
        fid, uid = req.param("file"), req.user.id
        row, _ = await db.read(lambda c: store.file_row(c, uid, fid, "editor"))
        if row["kind"] != "binary" or not data:
            raise bad_request("This file takes no content.")
        owner = await db.read(lambda c: store.owner_of(c, row["project_id"]))
        await store.check_space(app, owner, len(data) - row["size"])
        digest = await asyncio.to_thread(files.put_blob, cfg.data_dir, data)

        def work(c):
            store.file_row(c, uid, fid, "editor")
            c.execute("UPDATE encrypted_files SET blob_sha256 = ?, size = ? WHERE id = ?", (digest, len(data), fid))
            store.touch(c, row["project_id"], fid)

        await db.write(work)
        app.quotas.forget(owner)
        return json_response({"ok": True})

    async def get_content(req: Request) -> Response:
        row, _ = await db.read(lambda c: store.file_row(c, req.user.id, req.param("file")))
        if not row["blob_sha256"]:
            raise not_found("This file has no content yet.")
        resp = Response(await asyncio.to_thread(files.get_blob, cfg.data_dir, row["blob_sha256"]),
                        content_type="application/octet-stream")
        resp.set_header("content-security-policy", "sandbox")
        return resp

    async def get_state(req: Request) -> Response:
        fid = req.param("file")
        return json_response(await db.read(
            lambda c: (store.file_row(c, req.user.id, fid), store.state(c, fid))[1]))

    async def patch_file(req: Request) -> Response:
        """A new sealed path, or in and out of the trash."""
        body = await body_of(req)
        fid, uid = req.param("file"), req.user.id
        meta = store.sealed(body["meta"], store.MAX_META) if "meta" in body else None
        deleted = body.get("deleted")

        def work(c):
            row, _ = store.file_row(c, uid, fid, "editor", trashed=True)
            if meta is not None and not c.execute(
                    "UPDATE encrypted_files SET meta = ?, meta_revision = meta_revision + 1 WHERE id = ?"
                    " AND meta_revision = ?", (meta, fid, body.get("revision"))).rowcount:
                raise HTTPError(409, "conflict", "Someone else changed this just now. Reload the page.")
            if isinstance(deleted, bool):
                c.execute("UPDATE encrypted_files SET deleted_at = ? WHERE id = ?",
                          (time.time() if deleted else None, fid))
            store.touch(c, row["project_id"], fid)

        await db.write(work)
        if deleted:
            app.encrypted.close_file(fid)
        return json_response({"ok": True})

    async def delete_file(req: Request) -> Response:
        """For good, with its history."""
        fid, uid = req.param("file"), req.user.id

        def work(c):
            row, _ = store.file_row(c, uid, fid, "editor", trashed=True)
            c.execute("DELETE FROM encrypted_files WHERE id = ?", (fid,))
            return store.owner_of(c, row["project_id"])

        app.quotas.forget(await db.write(work))
        app.encrypted.close_file(fid)
        return json_response({"ok": True})

    # -- versions ---------------------------------------------------------------------
    async def list_versions(req: Request) -> Response:
        fid = req.param("file")

        def load(c):
            store.file_row(c, req.user.id, fid)
            return c.execute("SELECT id, version, label, author, created_at, length(data) AS size"
                             " FROM encrypted_snapshots WHERE file_id = ? ORDER BY version DESC, id DESC",
                             (fid,)).fetchall()

        return json_response({"versions": [
            {"id": r["id"], "version": r["version"], "label": r["label"], "author": r["author"],
             "createdAt": r["created_at"], "size": r["size"]} for r in await db.read(load)]})

    async def add_version(req: Request) -> Response:
        """A snapshot a browser made: now and then on its own, or named by someone."""
        limit = int(cfg.limits.max_document_bytes * MAX_SNAPSHOT_FACTOR)
        body = await body_of(req, limit + 20_000)
        fid, uid, version = req.param("file"), req.user.id, body.get("version")
        data = store.sealed(body.get("data"), limit, "The document")
        label = store.sealed(body["label"], store.MAX_LABEL) if body.get("label") is not None else None
        if isinstance(version, bool) or not isinstance(version, int) or version < 0:
            raise bad_request("Missing version.")
        if label is not None:
            owner = await db.read(lambda c: store.owner_of(c, store.file_row(c, uid, fid, "editor")[0]["project_id"]))
            await store.check_space(app, owner, len(data))

        def work(c):
            row, _ = store.file_row(c, uid, fid, "editor")
            if row["kind"] != "text":
                raise bad_request("This file has no versions.")
            return store.snapshot(c, fid, version, data, req.user.display_name, label)

        return json_response({"kept": await db.write(work)}, 201)

    async def get_version(req: Request) -> Response:
        fid = req.param("file")

        def load(c):
            store.file_row(c, req.user.id, fid)
            return c.execute("SELECT version, data FROM encrypted_snapshots WHERE file_id = ? AND id = ?",
                             (fid, req.param("version"))).fetchone()

        row = await db.read(load)
        if row is None:
            raise not_found("This version doesn't exist.")
        return json_response({"version": row["version"], "data": row["data"]})

    async def delete_version(req: Request) -> Response:
        fid = req.param("file")

        def work(c):
            store.file_row(c, req.user.id, fid, "editor")
            # The newest snapshot is what the document loads from, so it only loses its name.
            newest = c.execute("SELECT id FROM encrypted_snapshots WHERE file_id = ? ORDER BY version DESC, id DESC"
                               " LIMIT 1", (fid,)).fetchone()
            sql = ("UPDATE encrypted_snapshots SET label = NULL" if str(newest["id"]) == req.param("version")
                   else "DELETE FROM encrypted_snapshots")
            c.execute(f"{sql} WHERE file_id = ? AND id = ? AND label IS NOT NULL", (fid, req.param("version")))
            store.recount(c, fid)

        await db.write(work)
        return json_response({"ok": True})

    # -- people -------------------------------------------------------------------------
    async def invite(req: Request) -> Response:
        """A link to join. The browser adds the project's key after #, which it never sends."""
        body = await body_of(req)
        pid, uid, role, days = req.param("id"), req.user.id, body.get("role"), body.get("days")
        if role not in ("editor", "viewer") or days not in INVITE_DAYS:
            raise bad_request("Choose a role and how long the link works.")
        token, now = secrets.token_urlsafe(16), time.time()

        def work(c):
            store.require(c, uid, pid, "owner")
            c.execute("INSERT INTO encrypted_invites(token_hash, project_id, role, created_by, created_at, expires_at)"
                      " VALUES (?, ?, ?, ?, ?, ?)", (token_hash(token), pid, role, uid, now, now + days * 86400))

        await db.write(work)
        return json_response({"token": token}, 201)

    async def revoke_invites(req: Request) -> Response:
        pid = req.param("id")

        def work(c):
            store.require(c, req.user.id, pid, "owner")
            c.execute("DELETE FROM encrypted_invites WHERE project_id = ?", (pid,))

        await db.write(work)
        return json_response({"ok": True})

    def find_invite(c, token: str):
        row = c.execute("SELECT i.*, p.meta, p.meta_revision FROM encrypted_invites i JOIN encrypted_projects p ON p.id = i.project_id"
                        " WHERE i.token_hash = ? AND i.expires_at > ?", (token_hash(token), time.time())).fetchone()
        if row is None:
            raise not_found("This invitation has expired or was withdrawn. Ask for a new link.")
        return row

    async def get_invite(req: Request) -> Response:
        """What the browser needs to check the key in the link before joining."""
        row = await db.read(lambda c: find_invite(c, req.param("token")))
        return json_response({"project": row["project_id"], "meta": row["meta"], "role": row["role"],
                              "metaRevision": row["meta_revision"]})

    async def join(req: Request) -> Response:
        key = store.sealed((await body_of(req)).get("key"), store.MAX_KEY)
        uid = req.user.id

        def work(c):
            row = find_invite(c, req.param("token"))
            current = store.role_of(c, uid, row["project_id"])
            if current is None:
                c.execute("INSERT INTO encrypted_members(project_id, user_id, role, sealed_key, joined_at)"
                          " VALUES (?, ?, ?, ?, ?)", (row["project_id"], uid, row["role"], key, time.time()))
            elif store.RANK[current] < store.RANK[row["role"]]:
                c.execute("UPDATE encrypted_members SET role = ? WHERE project_id = ? AND user_id = ?",
                          (row["role"], row["project_id"], uid))
            return row["project_id"]

        return json_response({"project": await db.write(work)})

    async def member(req: Request) -> Response:
        """Change someone's role, remove them, or leave."""
        role = (await body_of(req)).get("role") if req.method == "PATCH" else None
        pid, uid = req.param("id"), req.user.id
        try:
            target = int(req.param("user"))
        except ValueError:
            raise not_found("No such member.") from None
        if req.method == "PATCH" and role not in ("editor", "viewer"):
            raise bad_request("Unknown role.")

        def work(c):
            store.require(c, uid, pid, "viewer" if role is None and target == uid else "owner")
            if store.role_of(c, target, pid) in (None, "owner"):
                raise bad_request("The owner stays. Delete the project instead.")
            if role is None:
                c.execute("DELETE FROM encrypted_members WHERE project_id = ? AND user_id = ?", (pid, target))
            else:
                c.execute("UPDATE encrypted_members SET role = ? WHERE project_id = ? AND user_id = ?",
                          (role, pid, target))

        await db.write(work)
        return json_response({"ok": True})

    # -- making PDFs in the browser -------------------------------------------------------
    async def kit(req: Request) -> Response:
        """The layout and pandoc's options for a PDF or Word file made in the browser (§6.4), without
        anything of the project: the browser adds its texts itself."""
        if not browser_render.installed():
            raise HTTPError(404, "not_installed", "This server can't make PDFs in the browser.")
        target = req.query.get("target", "pdf-typst")
        if target not in ("pdf-typst", "docx"):
            raise bad_request("Unknown output format.")
        lid = req.query.get("layout", "")
        if not app.layouts.usable(lid, req.user):
            lid = app.policy("default_layout")
        layout = app.layouts.get(lid)
        layout_dir = await asyncio.to_thread(app.layouts.cached_dir, layout, "layouts")
        data = await asyncio.to_thread(
            browser_render.build_kit, app, {"id": "encrypted", "lang": None}, None, jobs.ProjectSnapshot("encrypted"),
            layout, layout.validate_options({}), ["document.md"], layout_dir, app.layouts.filters_approved(layout),
            target)
        return json_response(data)

    async def layouts(req: Request) -> Response:
        return json_response({"layouts": [{"id": lay.id, "name": lay.name} for lay in app.layouts.visible(req.user.id)],
                              "default": app.policy("default_layout")})

    # -- turning an ordinary project into an encrypted one ----------------------------------
    async def shred(req: Request) -> Response:
        """Delete the readable original for good once the browser has checked its encrypted copy:
        texts, history, files, published pages, and everything rendered from it."""
        project, _ = await project_access(app, req, req.param("id"), "delete_project")
        pid = project["id"]
        if (await body_of(req)).get("confirm") != pid:
            raise bad_request("Confirm which project to delete.")

        def blobs_of(c):
            return {r[0] for sql in ("SELECT sha256 FROM assets WHERE project_id = ?",
                                     "SELECT materialized_sha256 FROM documents WHERE project_id = ?",
                                     "SELECT pending_sha256 FROM documents WHERE project_id = ?")
                    for r in c.execute(sql, (pid,)) if r[0]}

        blobs = await db.read(blobs_of)
        await app.purge_projects([pid])

        def leftovers(c):
            still = {b for b in blobs if c.execute(
                "SELECT 1 FROM assets WHERE sha256 = ?1 UNION SELECT 1 FROM documents WHERE materialized_sha256 = ?1"
                " OR pending_sha256 = ?1 UNION SELECT 1 FROM sync_state WHERE base_sha256 = ?1", (b,)).fetchone()}
            return blobs - still

        unused = await db.read(leftovers)

        def sweep():
            for digest in unused:
                files.blob_path(cfg.data_dir, digest).unlink(missing_ok=True)
            app.renderer.forget_project(pid)

        await asyncio.to_thread(sweep)
        # The write-ahead log still holds the pages the texts were on.
        await asyncio.to_thread(db.checkpoint)
        await db.execute("INSERT INTO audit_log(actor, action, target) VALUES (?, 'project.encrypt', ?)",
                         (f"user:{req.user.id}", pid))
        app.quotas.forget(req.user.id)
        return json_response({"ok": True})

    for method, path, fn in [
            ("GET", "/api/vault", get_vault), ("PUT", "/api/vault", put_vault), ("POST", "/api/vault/reset", reset_vault),
            ("GET", "/api/encrypted", list_all), ("POST", "/api/encrypted", create),
            ("GET", "/api/encrypted/kit", kit), ("GET", "/api/encrypted/layouts", layouts),
            ("GET", "/api/encrypted/invites/{token}", get_invite), ("POST", "/api/encrypted/invites/{token}", join),
            ("GET", "/api/encrypted/files/{file}", get_state), ("PATCH", "/api/encrypted/files/{file}", patch_file),
            ("DELETE", "/api/encrypted/files/{file}", delete_file),
            ("GET", "/api/encrypted/files/{file}/content", get_content),
            ("PUT", "/api/encrypted/files/{file}/content", put_content),
            ("GET", "/api/encrypted/files/{file}/versions", list_versions),
            ("POST", "/api/encrypted/files/{file}/versions", add_version),
            ("GET", "/api/encrypted/files/{file}/versions/{version}", get_version),
            ("DELETE", "/api/encrypted/files/{file}/versions/{version}", delete_version),
            ("GET", "/api/encrypted/{id}", get_project), ("PATCH", "/api/encrypted/{id}", patch_project),
            ("DELETE", "/api/encrypted/{id}", delete_project), ("POST", "/api/encrypted/{id}/files", create_file),
            ("POST", "/api/encrypted/{id}/invites", invite), ("DELETE", "/api/encrypted/{id}/invites", revoke_invites),
            ("PATCH", "/api/encrypted/{id}/members/{user}", member),
            ("DELETE", "/api/encrypted/{id}/members/{user}", member),
            ("POST", "/api/projects/{id}/shred", shred)]:
        app.router.add(method, path, handler(fn))
