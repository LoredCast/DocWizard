"""Live editing of encrypted texts over the page's socket (§15.1, §8.2).

The server is a sequencer: it gives sealed operations one order and passes them on. As in ordinary
documents a push must be based on the current version, else it is rejected and the browser rebases
(§8.1). It can't check what an operation does, so that is up to the browsers, which all hold the key.
"""

from __future__ import annotations

import asyncio
import weakref

from ..http.request import HTTPError, bad_request
from . import store

MAX_UPDATES = 100
MAX_OP = 900_000  # characters of base64; a frame holds 1 MiB


class Live:
    def __init__(self, app):
        self.app = app
        self.rooms: dict[str, dict[int, tuple]] = {}  # file -> connection key -> (connection, role, project)
        self._locks: weakref.WeakValueDictionary[str, asyncio.Lock] = weakref.WeakValueDictionary()

    def _lock(self, file_id: str) -> asyncio.Lock:
        """One push at a time per file, held until it has gone out, so everyone sees the same order."""
        return self._locks.setdefault(file_id, asyncio.Lock())

    # -- connections -----------------------------------------------------------
    def leave(self, conn, file_id: str | None = None) -> None:
        for fid in [file_id] if file_id else [f for f, room in self.rooms.items() if conn.key in room]:
            room = self.rooms.get(fid)
            if room and room.pop(conn.key, None):
                if room:
                    self._peers(fid)
                else:
                    del self.rooms[fid]

    def access(self, conn) -> list[tuple[str, str]]:
        """(project, role) of what this connection has open, for the hub's access checks."""
        return [(room[conn.key][2], room[conn.key][1]) for room in self.rooms.values() if conn.key in room]

    def close_file(self, file_id: str) -> None:
        for conn, *_ in list(self.rooms.pop(file_id, {}).values()):
            conn.send({"t": "gone", "doc": file_id})

    def _peers(self, file_id: str) -> None:
        room = self.rooms.get(file_id, {})
        names = sorted({conn.user.display_name for conn, *_ in room.values()})
        for conn, *_ in room.values():
            conn.send({"t": "peers", "doc": file_id, "names": names})

    # -- messages ----------------------------------------------------------------
    async def message(self, conn, msg: dict) -> None:
        if conn.user is None:
            raise HTTPError(403, "forbidden", "Encrypted projects need an account.")
        file_id, kind = msg["doc"], msg.get("t")
        if kind == "close":
            self.leave(conn, file_id)
            return
        version = msg.get("version")
        if isinstance(version, bool) or not isinstance(version, int) or version < 0:
            raise bad_request("Missing version.")
        if kind == "open":
            await self._open(conn, file_id, version)
        elif kind == "push":
            await self._push(conn, file_id, version, msg.get("updates"))
        else:
            raise bad_request("Unknown message type.")

    async def _open(self, conn, file_id: str, version: int) -> None:
        async with self._lock(file_id):
            def load(c):
                row, role = store.file_row(c, conn.user.id, file_id)
                if row["kind"] != "text":
                    raise bad_request("This file isn't a text.")
                oldest = store.oldest_op(c, file_id)
                current = row["version"]
                # Operations this browser lacks may be gone already; it then loads the text afresh.
                missing = version > current or (version < current and (oldest is None or oldest > version))
                return row["project_id"], role, current, [] if missing else store.ops(c, file_id, version), missing

            project_id, role, current, updates, missing = await self.app.db.read(load)
            self.rooms.setdefault(file_id, {})[conn.key] = (conn, role, project_id)
            if missing:
                conn.send({"t": "reload", "doc": file_id, "version": current})
                return
            conn.send({"t": "opened", "doc": file_id, "version": current, "role": role})
            if updates:
                conn.send({"t": "updates", "doc": file_id, "from": version, "updates": updates})
            self._peers(file_id)

    async def _push(self, conn, file_id: str, version: int, updates) -> None:
        if conn.key not in self.rooms.get(file_id, {}):
            raise HTTPError(400, "not_open", "Open the document first.")
        if not isinstance(updates, list) or not 0 < len(updates) <= MAX_UPDATES:
            raise bad_request("Send 1 to 100 updates.")
        clean = []
        for u in updates:
            if not isinstance(u, dict) or not store.CLIENT_ID.match(str(u.get("clientID"))):
                raise bad_request("An update is malformed.")
            clean.append({"clientID": u["clientID"], "data": store.sealed(u.get("data"), MAX_OP, "An update")})
        async with self._lock(file_id):
            owner = await self.app.db.read(lambda c: store.owner_of(
                c, store.file_row(c, conn.user.id, file_id, "editor")[0]["project_id"]))
            await store.check_space(self.app, owner, sum(len(u["data"]) for u in clean), live=True)

            def work(c):
                store.file_row(c, conn.user.id, file_id, "editor")
                if store.append(c, file_id, version, clean):
                    return None
                return c.execute("SELECT version FROM encrypted_files WHERE id = ?", (file_id,)).fetchone()[0]

            current = await self.app.db.write(work)
            if current is not None:
                conn.send({"t": "rejected", "doc": file_id, "version": current})
                return
            for other, *_ in list(self.rooms.get(file_id, {}).values()):
                other.send({"t": "updates", "doc": file_id, "from": version, "updates": clean})
