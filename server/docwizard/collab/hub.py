"""WebSocket connections and the wire protocol (§8.2).

One socket per browser tab at ``/ws``, JSON text frames multiplexed by
``doc``. The upgrade checks ``Origin`` and the session cookie.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time

from ..auth import sessions, users
from ..auth.throttle import TokenBucket
from ..encrypted import store as encrypted_store
from ..http.request import HTTPError, Request
from ..logs import fields
from ..projects import service as svc
from ..sharing import links
from .authority import Peer, PushError

log = logging.getLogger("docwizard.hub")

MAX_FRAME = 1 << 20
MAX_OPEN_DOCS = 20
MAX_QUEUED = 512
# Access is checked again after every change that could end it. This catches what no change in this
# process announces: links and sessions that expire, and accounts changed from the command line.
RECHECK_SECONDS = 30


class Connection:
    def __init__(self, hub: Hub, send, user, guest=None, token: str = ""):
        self.hub = hub
        self.token = token
        self._send = send
        self.user = user
        self.guest = guest
        self.out: asyncio.Queue = asyncio.Queue()
        self.docs: dict[str, Peer] = {}
        self.rate = TokenBucket(200, 50)
        self.closed = False

    @property
    def key(self) -> int:
        return id(self)

    def send(self, message: dict) -> None:
        if self.closed:
            return
        if self.out.qsize() > MAX_QUEUED:
            # A client that doesn't keep up is disconnected; it reconnects and catches up.
            self.closed = True
            self.out.put_nowait(None)
            return
        self.out.put_nowait(message)

    def drop(self) -> None:
        """Close the socket. Messages it already sent do nothing; the browser reconnects and gets
        the access it has now."""
        self.hub.app.encrypted.leave(self)
        for doc_id, peer in self.docs.items():
            peer.role = None
            room = self.hub.app.rooms.loaded(doc_id)
            if room is not None:
                room.leave(self.key)
        if not self.closed:
            self.closed = True
            self.out.put_nowait(None)

    async def writer(self) -> None:
        while True:
            message = await self.out.get()
            if message is None:
                await self._send({"type": "websocket.close", "code": 1008})
                return
            await self._send({"type": "websocket.send", "text": json.dumps(message, ensure_ascii=False,
                                                                            separators=(",", ":"))})


class Hub:
    def __init__(self, app):
        self.app = app
        self.connections: set[Connection] = set()
        self._changed = asyncio.Event()
        app.on_startup(self._start)

    async def _start(self) -> None:
        loop = asyncio.get_running_loop()

        def changed() -> None:  # on the database's writer thread
            loop.call_soon_threadsafe(self._changed.set)

        self.app.db.on_access_change = changed
        self.app.spawn(self._recheck_forever(), "access-recheck")

    def recheck_soon(self) -> None:
        self._changed.set()

    async def _recheck_forever(self) -> None:
        while True:
            try:
                await asyncio.wait_for(self._changed.wait(), RECHECK_SECONDS)
            except asyncio.TimeoutError:
                pass
            self._changed.clear()
            try:
                await self.recheck()
            except Exception:  # noqa: BLE001
                log.exception("checking open connections failed")
                await asyncio.sleep(1)

    async def recheck(self) -> int:
        """Close connections whose session ended or whose role in an open document changed (§8.2)."""
        conns = [(conn, dict(conn.docs), self.app.encrypted.access(conn)) for conn in self.connections
                 if not conn.closed]
        if not conns:
            return 0

        def stale(c) -> list[Connection]:
            out = []
            for conn, docs, sealed in conns:
                user, guest = self._load_actor(c, conn.token)
                if (user is None and guest is None) or any(
                        self._role(c, user, guest, peer.project_id) != peer.role for peer in docs.values()) or any(
                        user is None or encrypted_store.role_of(c, user.id, pid) != role for pid, role in sealed):
                    out.append(conn)
            return out

        dropped = await self.app.db.read(stale)
        for conn in dropped:
            conn.drop()
        return len(dropped)

    def _load_actor(self, c, token: str):
        """The (user, guest) a session cookie stands for; both None without a valid session."""
        sess = sessions.load(c, token)
        if sess is not None and sess.user_id is not None:
            return users.get(c, sess.user_id), None
        if sess is not None and sess.guest_id is not None and self.app.policy("guests"):
            return None, links.load_guest(c, sess.guest_id, self.app.policy("guest_max_role"))
        return None, None

    @staticmethod
    def _role(c, user, guest, project_id: str) -> str | None:
        if user is not None:
            return svc.role_of(c, user.id, project_id)
        return guest.role if guest is not None and guest.project_id == project_id else None

    async def __call__(self, scope, receive, send) -> None:
        req = Request({**scope, "method": "GET"}, receive)
        cfg = self.app.cfg
        origin = req.headers.get("origin", "").lower()
        if scope.get("path") != "/ws" or origin != cfg.app_origin:
            await send({"type": "websocket.close", "code": 1008})
            return
        token = req.cookies.get(cfg.cookie_name, "")
        user, guest = await self.app.db.read(lambda c: self._load_actor(c, token))
        if user is None and guest is None:
            await send({"type": "websocket.close", "code": 1008})
            return
        message = await receive()
        if message["type"] != "websocket.connect":
            return
        await send({"type": "websocket.accept"})
        conn = Connection(self, send, user, guest, token)
        self.connections.add(conn)
        writer = asyncio.create_task(conn.writer())
        try:
            while not conn.closed:
                message = await receive()
                if message["type"] == "websocket.disconnect" or conn.closed:
                    break
                if message["type"] != "websocket.receive":
                    continue
                text = message.get("text")
                if text is None or len(text) > MAX_FRAME:
                    conn.send({"t": "error", "code": "bad_frame", "message": "Frames must be JSON text up to 1 MiB."})
                    continue
                if not conn.rate.allow("msg"):
                    conn.send({"t": "error", "code": "rate_limited", "message": "Too many messages."})
                    conn.closed = True
                    conn.out.put_nowait(None)
                    break
                try:
                    msg = json.loads(text)
                except ValueError:
                    conn.send({"t": "error", "code": "bad_json", "message": "Invalid JSON."})
                    continue
                if not isinstance(msg, dict):
                    continue
                try:
                    await self.dispatch(conn, msg)
                except (HTTPError, PushError) as exc:
                    conn.send({"t": "error", "code": exc.code, "doc": msg.get("doc"), "message": exc.message})
                except Exception:  # noqa: BLE001
                    log.exception("websocket message failed", extra=fields(t=msg.get("t")))
                    conn.send({"t": "error", "code": "internal", "doc": msg.get("doc"),
                               "message": "Something went wrong on the server."})
        finally:
            self.connections.discard(conn)
            renderer = getattr(self.app, "renderer", None)
            if renderer is not None:
                try:
                    await renderer.forget(conn.key)
                except Exception:  # noqa: BLE001
                    log.warning("preview tokens not expired", exc_info=True)
            self.app.encrypted.leave(conn)
            for doc_id in list(conn.docs):
                room = self.app.rooms.loaded(doc_id)
                if room is not None:
                    room.leave(conn.key)
            if not conn.closed:
                conn.closed = True
                conn.out.put_nowait(None)
            try:
                await asyncio.wait_for(writer, timeout=5)
            except (asyncio.TimeoutError, Exception):  # noqa: BLE001
                writer.cancel()

    async def dispatch(self, conn: Connection, msg: dict) -> None:
        kind = msg.get("t")
        doc_id = msg.get("doc")
        if not isinstance(doc_id, str):
            raise HTTPError(400, "bad_request", "Missing document.")
        if encrypted_store.FILE_ID.match(doc_id):
            await self.app.encrypted.message(conn, msg)
            return
        if kind == "open":
            await self._open(conn, doc_id, msg)
            return
        peer = conn.docs.get(doc_id)
        if peer is None:
            raise HTTPError(400, "not_open", "Open the document first.")
        rooms = self.app.rooms
        if kind == "close":
            conn.docs.pop(doc_id, None)
            room = rooms.loaded(doc_id)
            if room is not None:
                room.leave(conn.key)
            return
        room = await rooms.get(doc_id)
        if kind == "push":
            version = msg.get("version")
            if not isinstance(version, int):
                raise HTTPError(400, "bad_request", "Missing version.")
            ok = await room.call(lambda: room.push(peer, version, msg.get("updates")))
            if not ok:
                conn.send({"t": "rejected", "doc": doc_id, "version": room.version})
        elif kind == "merge":
            merge_id, base, text = msg.get("mergeId"), msg.get("base"), msg.get("text")
            if not (isinstance(merge_id, str) and 8 <= len(merge_id) <= 64 and isinstance(base, str)
                    and isinstance(text, str)):
                raise HTTPError(400, "bad_request", "Invalid merge.")
            reply = await room.call(lambda: room.merge(peer, merge_id, base, text))
            conn.send(reply)
        elif kind == "presence":
            version = msg.get("version")
            if not isinstance(version, int):
                raise HTTPError(400, "bad_request", "Missing version.")
            await room.call(lambda: room.presence(conn.key, version, msg.get("sel")))
        elif kind == "render":
            renderer = getattr(self.app, "renderer", None)
            if renderer is None:
                raise HTTPError(503, "unavailable", "Rendering is not available.")
            await renderer.request_preview(conn, peer, room, msg)
        else:
            raise HTTPError(400, "bad_request", "Unknown message type.")

    async def _open(self, conn: Connection, doc_id: str, msg: dict) -> None:
        version, client_id = msg.get("version"), msg.get("clientID")
        if not isinstance(version, int) or not isinstance(client_id, str):
            raise HTTPError(400, "bad_request", "Open needs a version and a client ID.")
        if doc_id not in conn.docs and len(conn.docs) >= MAX_OPEN_DOCS:
            raise HTTPError(429, "too_many_documents", "Close a document before opening another.")
        user, guest = conn.user, conn.guest

        def check(c):
            doc = svc.get_document(c, doc_id)
            if doc is None:
                return None, None, None
            role = self._role(c, *self._load_actor(c, conn.token), doc["project_id"])
            owner = c.execute("SELECT user_id, guest_id FROM collab_clients WHERE client_id = ? AND doc_id = ?",
                              (client_id, doc_id)).fetchone()
            return role, owner, doc["project_id"]

        role, owner, project_id = await self.app.db.read(check)
        if role is None:
            raise HTTPError(404, "not_found", "This document doesn't exist or you don't have access.")
        # Client IDs are issued by the server and only accepted from their owner (§8.3 rule 5).
        if owner is None or (owner["user_id"] != (user.id if user else None)
                             or owner["guest_id"] != (guest.id if guest else None)):
            raise HTTPError(403, "bad_client_id", "Reload the page to get a new client ID.")
        await self.app.db.execute("UPDATE collab_clients SET last_seen_at = ? WHERE client_id = ?",
                                  (time.time(), client_id))
        peer = Peer(send=conn.send, user_id=user.id if user else None,
                    name=user.display_name if user else guest.label, role=role, client_id=client_id,
                    guest_id=guest.id if guest else None, project_id=project_id)
        conn.docs[doc_id] = peer
        room = await self.app.rooms.get(doc_id)
        await room.call(lambda: room.open(conn.key, peer, version))
