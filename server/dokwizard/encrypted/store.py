"""Rows of encrypted projects (§15.1). Every function takes a connection; nothing here can read a text."""

from __future__ import annotations

import re
import sqlite3
import time

from ..http.request import HTTPError, bad_request, not_found
from ..projects import history
from ..projects.quota import QuotaExceeded

PROJECT_ID = re.compile(r"^ep_[0-9a-f]{32}$")
FILE_ID = re.compile(r"^ef_[0-9a-f]{32}$")
CLIENT_ID = re.compile(r"^ec_[0-9a-f]{32}$")
SEALED = re.compile(r"^[A-Za-z0-9+/]+={0,2}$")

OP_DAYS = 7  # how long operations before the newest snapshot stay, for browsers that were offline
TRASH_DAYS = 30
MAX_META = 8_000
MAX_KEY = 400
MAX_LABEL = 1_000
RANK = {"viewer": 0, "editor": 1, "owner": 2}


def sealed(value, limit: int, what: str = "The data") -> str:
    """A base64 ciphertext as a browser sends it."""
    if not isinstance(value, str) or not SEALED.match(value) or len(value) % 4:
        raise bad_request(f"{what} isn't in the expected form.")
    if len(value) > limit:
        raise HTTPError(413, "too_large", f"{what} is too large.")
    return value


async def check_space(app, owner_id: int, growth: int, *, live: bool = False) -> None:
    try:
        await app.quotas.check_account(owner_id, growth, live=live)
    except QuotaExceeded as exc:
        raise HTTPError(413, exc.code, exc.message) from None


def role_of(c: sqlite3.Connection, user_id: int, project_id: str) -> str | None:
    row = c.execute("SELECT role FROM encrypted_members WHERE project_id = ? AND user_id = ?",
                    (project_id, user_id)).fetchone()
    return row[0] if row else None


def require(c: sqlite3.Connection, user_id: int, project_id: str, needs: str = "viewer") -> str:
    role = role_of(c, user_id, project_id)
    if role is None:
        raise not_found("This project doesn't exist or you don't have access.")
    if RANK[role] < RANK[needs]:
        raise HTTPError(403, "forbidden", "Your role in this project doesn't allow this.")
    return role


def file_row(c: sqlite3.Connection, user_id: int, file_id: str, needs: str = "viewer",
             *, trashed: bool = False) -> tuple[sqlite3.Row, str]:
    row = c.execute("SELECT * FROM encrypted_files WHERE id = ?", (file_id,)).fetchone()
    if row is None or role_of(c, user_id, row["project_id"]) is None or (row["deleted_at"] and not trashed):
        raise not_found("This file doesn't exist or you don't have access.")
    return row, require(c, user_id, row["project_id"], needs)


def owner_of(c: sqlite3.Connection, project_id: str) -> int:
    return c.execute("SELECT owner_id FROM encrypted_projects WHERE id = ?", (project_id,)).fetchone()[0]


def touch(c: sqlite3.Connection, project_id: str, file_id: str | None = None) -> None:
    now = time.time()
    c.execute("UPDATE encrypted_projects SET updated_at = ? WHERE id = ?", (now, project_id))
    if file_id:
        c.execute("UPDATE encrypted_files SET updated_at = ? WHERE id = ?", (now, file_id))


def list_projects(c: sqlite3.Connection, user_id: int) -> list[dict]:
    rows = c.execute(
        "SELECT p.id, p.meta, p.meta_revision, p.updated_at, m.role, m.sealed_key,"
        " (SELECT COUNT(*) FROM encrypted_members x WHERE x.project_id = p.id) AS members,"
        " (SELECT COALESCE(SUM(size), 0) FROM encrypted_files f WHERE f.project_id = p.id) AS size"
        " FROM encrypted_projects p JOIN encrypted_members m ON m.project_id = p.id AND m.user_id = ?"
        " ORDER BY p.updated_at DESC", (user_id,)).fetchall()
    return [{"id": r["id"], "meta": r["meta"], "metaRevision": r["meta_revision"], "updatedAt": r["updated_at"],
             "role": r["role"], "key": r["sealed_key"], "members": r["members"], "size": r["size"]} for r in rows]


def project(c: sqlite3.Connection, user_id: int, project_id: str) -> dict:
    require(c, user_id, project_id)
    base = next(p for p in list_projects(c, user_id) if p["id"] == project_id)
    files = c.execute("SELECT * FROM encrypted_files WHERE project_id = ? ORDER BY id", (project_id,)).fetchall()
    members = c.execute(
        "SELECT u.id, u.username, u.display_name, m.role FROM encrypted_members m JOIN users u ON u.id = m.user_id"
        " WHERE m.project_id = ? ORDER BY m.joined_at", (project_id,)).fetchall()
    invites = c.execute("SELECT COUNT(*) FROM encrypted_invites WHERE project_id = ? AND expires_at > ?",
                        (project_id, time.time())).fetchone()[0]
    return {**base, "files": [
        {"id": f["id"], "kind": f["kind"], "meta": f["meta"], "metaRevision": f["meta_revision"],
         "version": f["version"], "size": f["size"], "updatedAt": f["updated_at"], "deleted": bool(f["deleted_at"])}
        for f in files],
        "memberList": [{"id": m["id"], "username": m["username"], "name": m["display_name"], "role": m["role"]}
                       for m in members], "invites": invites}


def recount(c: sqlite3.Connection, file_id: str) -> None:
    """A text's size: its newest snapshot, the operations after it, and the versions people named."""
    c.execute(
        "UPDATE encrypted_files SET size ="
        " COALESCE((SELECT length(data) FROM encrypted_snapshots WHERE file_id = :f"
        "   ORDER BY version DESC, id DESC LIMIT 1), 0)"
        " + COALESCE((SELECT SUM(length(data)) FROM encrypted_ops WHERE file_id = :f AND version >="
        "   COALESCE((SELECT MAX(version) FROM encrypted_snapshots WHERE file_id = :f), 0)), 0)"
        " + COALESCE((SELECT SUM(length(data)) FROM encrypted_snapshots WHERE file_id = :f AND label IS NOT NULL), 0)"
        " WHERE id = :f", {"f": file_id})


def state(c: sqlite3.Connection, file_id: str) -> dict:
    """The newest snapshot of a text and the operations after it."""
    snap = c.execute("SELECT version, data FROM encrypted_snapshots WHERE file_id = ?"
                     " ORDER BY version DESC, id DESC LIMIT 1", (file_id,)).fetchone()
    since = snap["version"] if snap else 0
    return {"version": c.execute("SELECT version FROM encrypted_files WHERE id = ?", (file_id,)).fetchone()[0],
            "snapshot": {"version": snap["version"], "data": snap["data"]} if snap else None,
            "ops": ops(c, file_id, since)}


def ops(c: sqlite3.Connection, file_id: str, since: int) -> list[dict]:
    return [{"clientID": r["client_id"], "data": r["data"]} for r in c.execute(
        "SELECT client_id, data FROM encrypted_ops WHERE file_id = ? AND version >= ? ORDER BY version",
        (file_id, since))]


def oldest_op(c: sqlite3.Connection, file_id: str) -> int | None:
    return c.execute("SELECT MIN(version) FROM encrypted_ops WHERE file_id = ?", (file_id,)).fetchone()[0]


def append(c: sqlite3.Connection, file_id: str, version: int, updates: list[dict]) -> bool:
    """Append operations at *version*; False when the text has moved on since."""
    growth = sum(len(u["data"]) for u in updates)
    done = c.execute("UPDATE encrypted_files SET version = version + ?, size = size + ? WHERE id = ? AND version = ?"
                     " AND deleted_at IS NULL", (len(updates), growth, file_id, version)).rowcount
    if not done:
        return False
    now = time.time()
    c.executemany("INSERT INTO encrypted_ops(file_id, version, client_id, data, created_at) VALUES (?, ?, ?, ?, ?)",
                  [(file_id, version + i, u["clientID"], u["data"], now) for i, u in enumerate(updates)])
    row = c.execute("SELECT project_id FROM encrypted_files WHERE id = ?", (file_id,)).fetchone()
    touch(c, row[0], file_id)
    return True


def snapshot(c: sqlite3.Connection, file_id: str, version: int, data: str, author: str,
             label: str | None = None) -> bool:
    """Keep a text at *version*. Unnamed ones that add nothing are ignored."""
    current = c.execute("SELECT version FROM encrypted_files WHERE id = ?", (file_id,)).fetchone()[0]
    newest = c.execute("SELECT MAX(version) FROM encrypted_snapshots WHERE file_id = ?", (file_id,)).fetchone()[0]
    if version > current or (label is None and newest is not None and version <= newest):
        return False
    now = time.time()
    c.execute("INSERT INTO encrypted_snapshots(file_id, version, data, label, author, created_at)"
              " VALUES (?, ?, ?, ?, ?, ?)", (file_id, version, data, label, author, now))
    thin(c, file_id, now)
    recount(c, file_id)
    return True


def thin(c: sqlite3.Connection, file_id: str, now: float) -> None:
    """The same tiers as for other documents (§8.5): the last snapshot of each period stays."""
    rows = c.execute("SELECT id, created_at FROM encrypted_snapshots WHERE file_id = ? AND label IS NULL"
                     " ORDER BY version, id", (file_id,)).fetchall()
    drop = []
    for row, nxt in zip(rows, rows[1:]):
        key = history.bucket(now - row["created_at"], row["created_at"])
        if key is not None and key == history.bucket(now - nxt["created_at"], nxt["created_at"]):
            drop.append((row["id"],))
    c.executemany("DELETE FROM encrypted_snapshots WHERE id = ?", drop)
    newest = c.execute("SELECT MAX(version) FROM encrypted_snapshots WHERE file_id = ?", (file_id,)).fetchone()[0]
    c.execute("DELETE FROM encrypted_ops WHERE file_id = ? AND version < ? AND created_at < ?",
              (file_id, newest or 0, now - OP_DAYS * 86400))


def housekeeping(c: sqlite3.Connection, now: float) -> int:
    c.execute("DELETE FROM encrypted_invites WHERE expires_at < ?", (now,))
    return c.execute("DELETE FROM encrypted_files WHERE deleted_at < ?", (now - TRASH_DAYS * 86400,)).rowcount
