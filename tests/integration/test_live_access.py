"""Open editors lose access when it is withdrawn, not at the next page load (§13.3)."""

import re

from tests.asgi_client import Client
from tests.integration.test_collab import connect, insert_at_end, new_project, open_editor
from tests.integration.test_sharing import make_user


async def bob_editing(app, client):
    pid = await new_project(client)
    bob = await make_user(app, "bob")
    bob.csrf = (await bob.get("/api/me")).json()["csrf"]
    r = await client.post(f"/api/projects/{pid}/members", json={"username": "bob", "role": "editor"})
    assert r.status == 200, r.text
    snap = await open_editor(bob, pid)
    uid = (await app.db.fetchone("SELECT id FROM users WHERE username = 'bob'"))[0]
    return pid, bob, uid, snap, await connect(app, bob, snap)


async def push(ws, snap, text="late edit"):
    await ws.send({"t": "push", "doc": snap["doc"]["id"], "version": snap["version"], "updates": [
        {"clientID": snap["clientID"], "changes": insert_at_end(snap["text"], text)}]})


async def assert_shut_out(app, ws, snap):
    """The socket closes, and an edit sent on it changes nothing."""
    assert await ws.recv_until("never", 5) is None and ws.closed == 1008
    await push(ws, snap)
    room = await app.rooms.get(snap["doc"]["id"])
    assert "late edit" not in room.text() and not room.peers


async def test_removed_member(app, client):
    pid, bob, uid, snap, ws = await bob_editing(app, client)
    assert (await client.request("DELETE", f"/api/projects/{pid}/members", json={"userId": uid})).status == 200
    await assert_shut_out(app, ws, snap)


async def test_lower_role_reconnects_read_only(app, client):
    pid, bob, uid, snap, ws = await bob_editing(app, client)
    r = await client.post(f"/api/projects/{pid}/members", json={"username": "bob", "role": "viewer"})
    assert r.status == 200, r.text
    await assert_shut_out(app, ws, snap)
    again = await connect(app, bob, snap)
    await push(again, snap)
    assert (await again.recv_until("error"))["code"] == "forbidden"
    await again.close()


async def test_suspended_user_and_deleted_project(app, client):
    pid, bob, uid, snap, ws = await bob_editing(app, client)
    r = await client.post(f"/admin/users/{uid}", form={"_csrf": client.csrf, "action": "suspend"})
    assert r.status == 303, r.text
    await assert_shut_out(app, ws, snap)
    mine = await open_editor(client, pid)
    ws = await connect(app, client, mine)
    await app.db.execute("UPDATE projects SET deleted_at = '2026-01-01' WHERE id = ?", (pid,))
    assert await ws.recv_until("never", 5) is None


async def test_other_devices_logged_out(app, client):
    pid = await new_project(client)
    phone = Client(app)
    await phone.login("jane", "correct horse battery")
    phone_snap, snap = await open_editor(phone, pid), await open_editor(client, pid)
    phone_ws, ws = await connect(app, phone, phone_snap), await connect(app, client, snap)
    page = (await client.get("/settings")).text
    csrf = re.search(r'name="_csrf" value="([^"]+)"', page).group(1)
    r = await client.post("/settings/sessions/revoke", form={"_csrf": csrf, "all_others": "1"})
    assert r.status == 303, r.text
    assert await phone_ws.recv_until("never", 5) is None and phone_ws.closed == 1008
    # This device keeps its editor.
    await push(ws, snap, "still here")
    assert await ws.recv_until("updates") is not None
    await ws.close()


async def test_guest_link_revoked_or_expired(app, client):
    pid = await new_project(client)
    for how in ("revoke", "expire", "guests-off"):
        r = await client.post(f"/api/projects/{pid}/shares", json={"role": "editor"})
        assert r.status == 201, r.text
        guest = Client(app)
        token = r.json()["url"].rsplit("/", 1)[1]
        assert (await guest.post(f"/s/{token}", form={"name": "Eve"})).status == 303
        guest.csrf = (await guest.get("/api/me")).json()["csrf"]
        snap = await open_editor(guest, pid)
        ws = await connect(app, guest, snap)
        if how == "revoke":
            sid = max(x["id"] for x in (await client.get(f"/api/projects/{pid}/shares")).json()["links"])
            assert (await client.request("DELETE", f"/api/projects/{pid}/shares/{sid}")).status == 200
        elif how == "expire":
            await app.db.execute("UPDATE share_links SET expires_at = 1 WHERE revoked_at IS NULL")
        else:
            await app.set_setting("guests", False)
        await assert_shut_out(app, ws, snap)


async def test_unrelated_changes_keep_editors_open(app, client):
    pid, bob, uid, snap, ws = await bob_editing(app, client)
    await make_user(app, "olga")
    await client.post(f"/api/projects/{pid}/members", json={"username": "olga", "role": "viewer"})
    await app.db.execute("DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = 'olga')")
    assert await app._ws_handler.recheck() == 0
    await push(ws, snap, "still here")
    assert await ws.recv_until("updates") is not None
    await ws.close()
