"""The project page's tabs, its folded settings and the forms that save themselves (§25.6)."""

import re

from tests.asgi_client import Client
from tests.integration.test_home_organize import new_project


def panels(text: str) -> dict[str, bool]:
    """Each tab panel and whether it shows."""
    return {name: "hidden" not in rest for name, rest in re.findall(r'data-panel="(\w+)"([^>]*)>', text)}


async def test_tabs_work_without_javascript(client):
    pid = await new_project(client, "Paper")
    assert panels((await client.get(f"/p/{pid}")).text) == {"files": True, "activity": False, "settings": False}
    page = (await client.get(f"/p/{pid}?tab=settings")).text
    assert panels(page) == {"files": False, "activity": False, "settings": True}
    assert re.search(r'data-tab="settings" aria-current="page"', page)
    assert panels((await client.get(f"/p/{pid}?activity=more")).text)["activity"]
    assert panels((await client.get(f"/p/{pid}?tab=nonsense")).text)["files"]
    # Seldom used settings are folded, and one can be opened from the address.
    assert re.search(r'<details class="card fold" id="members">', page)
    assert re.search(r'<details class="card fold" id="members" open>', (await client.get(f"/p/{pid}?tab=settings&open=members")).text)


async def test_forms_lead_back_to_their_section(client):
    pid = await new_project(client, "Paper")
    csrf = re.search(r'name="_csrf" value="([^"]+)"', (await client.get(f"/p/{pid}")).text).group(1)

    async def post(**form):
        r = await client.post(f"/p/{pid}", form={"_csrf": csrf, **form})
        assert r.status == 303
        return r.header("location")

    assert await post(action="add-word", words="Foucault") == f"/p/{pid}?tab=settings&open=dictionary#dictionary"
    link = await post(action="create-link", role="viewer")
    assert link.startswith(f"/p/{pid}?tab=settings&open=share&link=") and link.endswith("#share")
    page = (await client.get(link.split("#")[0])).text
    assert panels(page)["settings"] and re.search(r'id="share" open>', page) and "/s/" in page
    assert "tab=settings&open=members&error=" in await post(action="add-member", username="nobody", role="editor")


async def test_settings_answer_scripts_with_json(app, client):
    pid = await new_project(client, "Paper")
    csrf = re.search(r'name="_csrf" value="([^"]+)"', (await client.get(f"/p/{pid}")).text).group(1)
    json = {"accept": "application/json"}
    r = await client.post(f"/p/{pid}", form={"_csrf": csrf, "action": "language", "lang": "de"}, headers=json)
    assert r.status == 200 and r.json() == {"ok": True}
    assert (await app.db.fetchone("SELECT lang FROM projects WHERE id = ?", (pid,)))["lang"].startswith("de")
    r = await client.post(f"/p/{pid}", form={"_csrf": csrf, "action": "layout", "layout": "nope"}, headers=json)
    assert r.status == 400 and r.json()["error"]["message"] == "Unknown layout."
    # The usual checks still hold, and answer in JSON too.
    client.csrf = "wrong"
    r = await client.post(f"/p/{pid}", form={"action": "language", "lang": "fr"}, headers=json)
    assert r.status == 403 and "error" in r.json()
    r = await Client(app).post(f"/p/{pid}", form={"action": "language", "lang": "fr"}, headers=json)
    assert r.status == 401 and "error" in r.json()
