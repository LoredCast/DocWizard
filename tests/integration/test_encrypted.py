"""Encrypted projects on the server (§15.1): who may do what, order, limits. The encryption itself is
in the browser: tests/unit/encryption.test.mjs and tests/e2e/encrypted.test.mjs."""

import base64
import json
import secrets

from dokwizard.encrypted import store
from dokwizard.projects import service as svc
from tests.asgi_client import WebSocket
from tests.integration.test_collab import new_project
from tests.integration.test_sharing import make_user


def blob(n=48):
    return base64.b64encode(secrets.token_bytes(n)).decode()


def new_id(prefix):
    return prefix + secrets.token_hex(16)


VAULT = {"v": 1, "kdf": {"name": "argon2id", "t": 3, "m": 131072, "p": 1}, "salt": blob(16), "passphrase": blob(61),
         "recovery": blob(61)}


async def set_up(client, text=True):
    """An account with a vault, an encrypted project and a text in it."""
    assert (await client.request("PUT", "/api/vault", json={"vault": VAULT, "revision": 0})).status == 200
    pid, fid = new_id("ep_"), new_id("ef_")
    r = await client.post("/api/encrypted", json={"id": pid, "meta": blob(), "key": blob(61)})
    assert r.status == 201, r.text
    r = await client.post(f"/api/encrypted/{pid}/files", json={
        "id": fid, "kind": "text" if text else "binary", "meta": blob(), "data": blob() if text else None})
    assert r.status == 201, r.text
    return pid, fid


class Socket(WebSocket):
    async def until(self, kind):
        while True:
            msg = await self.recv()
            if msg["t"] == kind:
                return msg


async def connect(app, client):
    ws = Socket(app, client)
    assert await ws.connect()
    return ws


async def join(owner, other, pid, role):
    token = (await owner.post(f"/api/encrypted/{pid}/invites", json={"role": role, "days": 1})).json()["token"]
    r = await other.post(f"/api/encrypted/invites/{token}", json={"key": blob(61)})
    assert r.status == 200, r.text
    return token


async def test_vault_changes_only_from_the_current_one(client):
    assert (await client.get("/api/vault")).json() == {"vault": None, "revision": 0}
    r = await client.post("/api/encrypted", json={"id": new_id("ep_"), "meta": blob(), "key": blob(61)})
    assert r.status == 409 and r.json()["error"]["code"] == "no_vault"
    assert (await client.request("PUT", "/api/vault", json={"vault": VAULT, "revision": 0})).json() == {"revision": 1}
    # Neither a second set-up nor an old page may overwrite the keys: that would lose every project.
    for revision in (0, 2):
        assert (await client.request("PUT", "/api/vault", json={"vault": VAULT, "revision": revision})).status == 409
    assert (await client.request("PUT", "/api/vault", json={"vault": VAULT, "revision": 1})).json() == {"revision": 2}
    bad = {**VAULT, "master": "plain"}
    assert (await client.request("PUT", "/api/vault", json={"vault": bad, "revision": 2})).status == 400
    assert (await client.get("/api/vault")).json()["vault"] == VAULT


async def test_only_members_and_only_what_their_role_allows(app, client):
    pid, fid = await set_up(client)
    eve = await make_user(app, "eve")
    vic = await make_user(app, "vic")
    for method, url in [("GET", f"/api/encrypted/{pid}"), ("GET", f"/api/encrypted/files/{fid}"), ("GET", f"/e/{pid}"),
                        ("GET", f"/e/{pid}/{fid}"), ("GET", f"/api/encrypted/files/{fid}/versions"),
                        ("DELETE", f"/api/encrypted/{pid}"), ("DELETE", f"/api/encrypted/files/{fid}"),
                        ("DELETE", f"/api/encrypted/{pid}/invites")]:
        assert (await eve.request(method, url)).status == 404, (method, url)
    await join(client, vic, pid, "viewer")
    assert (await vic.get(f"/api/encrypted/{pid}")).status == 200
    assert (await vic.get(f"/e/{pid}/{fid}")).status == 200
    for method, url, body in [
            ("PATCH", f"/api/encrypted/{pid}", {"meta": blob(), "revision": 1}), ("DELETE", f"/api/encrypted/{pid}", None),
            ("PATCH", f"/api/encrypted/files/{fid}", {"deleted": True}), ("DELETE", f"/api/encrypted/files/{fid}", None),
            ("POST", f"/api/encrypted/{pid}/files", {"id": new_id("ef_"), "kind": "text", "meta": blob(), "data": blob()}),
            ("POST", f"/api/encrypted/files/{fid}/versions", {"version": 0, "data": blob(), "label": blob()}),
            ("POST", f"/api/encrypted/{pid}/invites", {"role": "editor", "days": 1})]:
        assert (await vic.request(method, url, json=body)).status == 403, (method, url)
    # Each member gets their own copy of the key, nobody else's.
    keys = [(await c.get(f"/api/encrypted/{pid}")).json()["key"] for c in (client, vic)]
    assert keys[0] != keys[1]
    # An ordinary API can't reach an encrypted project, whatever its id.
    for url in (f"/api/projects/{pid}", f"/api/projects/{pid}/archive", f"/p/{pid}", f"/api/documents/{fid}/versions"):
        assert (await client.get(url)).status == 404, url


async def test_only_ciphertext_shapes_are_taken(client):
    pid, _ = await set_up(client)
    for data in ("plain text", "", None, "YWJj\n", "YWJ", 5, blob(store.MAX_META)):
        r = await client.post(f"/api/encrypted/{pid}/files", json={"id": new_id("ef_"), "kind": "text", "meta": data, "data": blob()})
        assert r.status in (400, 413), data
    for fid in ("ef_short", "d_" + "0" * 32, "../x", None):
        r = await client.post(f"/api/encrypted/{pid}/files", json={"id": fid, "kind": "text", "meta": blob(), "data": blob()})
        assert r.status == 400, fid


async def test_invitations_end(app, client):
    pid, _ = await set_up(client)
    ben = await make_user(app, "ben")
    token = await join(client, ben, pid, "editor")
    ben_id = (await app.db.fetchone("SELECT id FROM users WHERE username = 'ben'"))["id"]
    r = await client.request("DELETE", f"/api/encrypted/{pid}/members/{ben_id}")
    assert r.status == 200 and (await ben.get(f"/api/encrypted/{pid}")).status == 404
    assert (await client.request("DELETE", f"/api/encrypted/{pid}/invites")).status == 200
    assert (await ben.post(f"/api/encrypted/invites/{token}", json={"key": blob(61)})).status == 404
    token = (await client.post(f"/api/encrypted/{pid}/invites", json={"role": "viewer", "days": 1})).json()["token"]
    assert not await app.db.fetchone("SELECT 1 FROM encrypted_invites WHERE token_hash = ?", (token,))
    await app.db.execute("UPDATE encrypted_invites SET expires_at = 1")
    assert (await ben.get(f"/api/encrypted/invites/{token}")).status == 404
    owner_id = (await app.db.fetchone("SELECT owner_id FROM encrypted_projects"))["owner_id"]
    assert (await client.request("DELETE", f"/api/encrypted/{pid}/members/{owner_id}")).status == 400


async def test_live_updates_have_one_order(app, client):
    pid, fid = await set_up(client)
    ben = await make_user(app, "ben")
    vic = await make_user(app, "vic")
    await join(client, ben, pid, "editor")
    await join(client, vic, pid, "viewer")
    a, b, v = [await connect(app, c) for c in (client, ben, vic)]
    for ws in (a, b, v):
        await ws.send({"t": "open", "doc": fid, "version": 0})
        assert (await ws.until("opened"))["version"] == 0

    def update():
        return {"clientID": new_id("ec_"), "data": blob()}

    one, two = update(), update()
    await a.send({"t": "push", "doc": fid, "version": 0, "updates": [one]})
    for ws in (a, b, v):
        got = await ws.until("updates")
        assert got["from"] == 0 and got["updates"] == [one]
    await b.send({"t": "push", "doc": fid, "version": 0, "updates": [two]})  # based on an old version
    assert (await b.until("rejected"))["version"] == 1
    await b.send({"t": "push", "doc": fid, "version": 1, "updates": [two]})
    assert (await a.until("updates"))["updates"] == [two]
    await v.send({"t": "push", "doc": fid, "version": 2, "updates": [update()]})
    assert (await v.until("error"))["code"] == "forbidden"
    await a.send({"t": "push", "doc": fid, "version": 2, "updates": [{"clientID": "x", "data": blob()}]})
    assert (await a.until("error"))["code"] == "bad_request"
    state = (await client.get(f"/api/encrypted/files/{fid}")).json()
    assert state["version"] == 2 and [o["data"] for o in state["ops"]] == [one["data"], two["data"]]
    # A snapshot shortens what a new page loads; one from the future is ignored.
    url = f"/api/encrypted/files/{fid}/versions"
    assert (await client.post(url, json={"version": 9, "data": blob()})).json() == {"kept": False}
    assert (await client.post(url, json={"version": 2, "data": blob()})).json() == {"kept": True}
    assert (await client.get(f"/api/encrypted/files/{fid}")).json()["ops"] == []
    # Deleting it closes the open pages.
    await client.request("PATCH", f"/api/encrypted/files/{fid}", json={"deleted": True})
    assert (await b.until("gone"))["doc"] == fid
    for ws in (a, b, v):
        await ws.close()


async def test_a_removed_member_stops_receiving(app, client):
    pid, fid = await set_up(client)
    ben = await make_user(app, "ben")
    await join(client, ben, pid, "editor")
    ws = await connect(app, ben)
    await ws.send({"t": "open", "doc": fid, "version": 0})
    await ws.until("opened")
    ben_id = (await app.db.fetchone("SELECT id FROM users WHERE username = 'ben'"))["id"]
    await client.request("DELETE", f"/api/encrypted/{pid}/members/{ben_id}")
    await ws.send({"t": "push", "doc": fid, "version": 0, "updates": [{"clientID": new_id("ec_"), "data": blob()}]})
    # The page is told it is gone, or cut off; either way the edit isn't taken.
    seen = []
    while (msg := await ws.recv()) is not None and msg["t"] not in ("gone", "error"):
        seen.append(msg["t"])
    assert "updates" not in seen
    assert (await client.get(f"/api/encrypted/files/{fid}")).json()["version"] == 0
    await ws.close()


async def test_storage_counts(app, client):
    pid, fid = await set_up(client, text=False)
    uid = (await app.db.fetchone("SELECT id FROM users ORDER BY id LIMIT 1"))["id"]
    before = (await app.quotas.usage(uid))["used"]
    r = await client.request("PUT", f"/api/encrypted/files/{fid}/content", body=secrets.token_bytes(50_000))
    assert r.status == 200, r.text
    assert (await app.quotas.usage(uid))["used"] - before >= 50_000
    await app.db.execute("UPDATE users SET quota_bytes = 60000 WHERE id = ?", (uid,))
    app.quotas.forget()
    r = await client.request("PUT", f"/api/encrypted/files/{fid}/content", body=secrets.token_bytes(90_000))
    assert r.status == 413 and r.json()["error"]["code"] == "quota_exceeded"
    assert len((await client.get(f"/api/encrypted/files/{fid}/content")).body) == 50_000
    assert (await client.request("DELETE", f"/api/encrypted/{pid}")).status == 200
    assert (await app.quotas.usage(uid))["used"] == before


async def test_reset_needs_the_username(app, client):
    pid, _ = await set_up(client)
    name = (await app.db.fetchone("SELECT username FROM users ORDER BY id LIMIT 1"))["username"]
    assert (await client.post("/api/vault/reset", json={"confirm": "x"})).status == 400
    assert (await client.get(f"/api/encrypted/{pid}")).status == 200
    assert (await client.post("/api/vault/reset", json={"confirm": name})).status == 200
    assert (await client.get("/api/vault")).json()["vault"] is None
    assert (await client.get("/api/encrypted")).json() == {"projects": []}


async def test_shredding_an_ordinary_project(app, client):
    pid = await new_project(client)
    r = await client.request("PUT", f"/api/projects/{pid}/assets/notes.md", body=b"Heuschnupfen im Mai")
    assert r.status in (200, 201), r.text
    eve = await make_user(app, "eve")
    assert (await eve.post(f"/api/projects/{pid}/shred", json={"confirm": pid})).status == 404
    assert (await client.post(f"/api/projects/{pid}/shred", json={"confirm": "x"})).status == 400
    assert (await client.post(f"/api/projects/{pid}/shred", json={"confirm": pid})).status == 200
    assert (await client.get(f"/api/projects/{pid}")).status == 404
    left = [f for f in app.cfg.data_dir.rglob("*") if f.is_file() and b"Heuschnupfen" in f.read_bytes()]
    assert left == []


async def test_can_be_switched_off(app, client):
    app.cfg.security.encrypted_projects = False
    assert (await client.get("/api/vault")).status == 404
    assert 'name="encrypt"' not in (await client.get("/")).text
    app.cfg.security.encrypted_projects = True
    assert 'name="encrypt"' in (await client.get("/")).text
    # Without the script a checked box never makes a readable project.
    csrf = client.csrf
    r = await client.post("/projects", form={"_csrf": csrf, "name": "Geheim", "encrypt": "1"})
    assert r.status == 303 and "error=" in r.header("location")
    uid = (await app.db.fetchone("SELECT id FROM users ORDER BY id LIMIT 1"))["id"]
    assert await app.db.read(lambda c: svc.list_projects(c, uid)) == []
    assert json.dumps(VAULT) not in (await client.get("/")).text
