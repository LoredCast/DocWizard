"""What a service around DocWizard sets per account (§13.8), and render time and priority (§9.2)."""

import asyncio
import base64
import hashlib
import hmac
import json
import time
from urllib.parse import parse_qs, urlsplit

import pytest

from docwizard.auth import users
from docwizard.http.request import HTTPError
from docwizard.render.scheduler import Slots
from tests.asgi_client import Client
from tests.integration.test_collab import new_project
from tests.integration.test_render_fairness import fake_runs

KEY = "k" * 40
AUTH = {"Authorization": f"Bearer {KEY}"}


@pytest.fixture
def hosted(app):
    app.cfg.hosting.service_key = KEY
    app.cfg.hosting.account_url = "https://pay.example.org/enter"
    return Client(app)


async def me(app):
    return (await app.db.fetchone("SELECT id FROM users ORDER BY id LIMIT 1"))["id"]


async def test_slots_go_by_rank_and_survive_cancelling():
    slots, order = Slots(1), []
    await slots.acquire(0)

    async def job(name, rank):
        async with slots.hold(rank):
            order.append(name)

    tasks = {n: asyncio.create_task(job(n, r)) for n, r in [("late", 5), ("first", 1), ("gone", 2), ("last", 9)]}
    await asyncio.sleep(0)
    tasks["gone"].cancel()
    await asyncio.sleep(0)
    slots.release()
    await asyncio.gather(*tasks.values(), return_exceptions=True)
    assert order == ["first", "late", "last"] and slots.free == 1
    # Cancelled in the moment the slot was handed over: it isn't lost.
    await slots.acquire(0)
    task = asyncio.create_task(job("x", 0))
    await asyncio.sleep(0)
    slots.release()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert slots.free == 1


async def test_priority_counts_like_waiting_longer(app):
    r = app.renderer
    app.cfg.render.concurrency, app.cfg.render.fast_lane = 1, 0
    r.configure()
    order, release = [], asyncio.Event()

    async def job(name, priority):
        async with r.slot("html", priority):
            order.append(name)
            await release.wait()

    tasks = [asyncio.create_task(job("running", 0))]
    await asyncio.sleep(0.01)
    for name, priority in [("free1", 0), ("free2", 0), ("plus", 1)]:
        tasks.append(asyncio.create_task(job(name, priority)))
        await asyncio.sleep(0.01)
    release.set()
    await asyncio.gather(*tasks)
    assert order == ["running", "plus", "free1", "free2"]


async def test_service_api_needs_its_key(app, client):
    uid = await me(app)
    anon = Client(app)
    assert (await anon.get(f"/api/service/accounts/{uid}", headers=AUTH)).status == 404  # not set up
    app.cfg.hosting.service_key = KEY
    for headers in ({}, {"Authorization": "Bearer wrong"}, {"Authorization": f"Basic {KEY}"}):
        assert (await anon.get(f"/api/service/accounts/{uid}", headers=headers)).status == 401
    assert (await client.get(f"/api/service/accounts/{uid}")).status == 401  # an admin's session isn't enough


async def test_service_sets_limits(app, client, hosted):
    uid = await me(app)
    url = f"/api/service/accounts/{uid}"
    r = await hosted.request("PUT", url + "/limits", headers=AUTH, json={
        "quotaBytes": 5_000_000, "renderPriority": 1, "renderSecondsMonth": 7200, "renderTimeoutSeconds": 240, "plan": "Plus"})
    assert r.status == 200, r.text
    assert r.json()["plan"] == "Plus" and r.json()["limits"]["renderPriority"] == 1
    assert (await app.quotas.usage(uid))["limit"] == 5_000_000
    settings = (await client.get("/settings")).text
    assert "of 120 minutes" in settings and "Plan: Plus" in settings and 'href="/account/plan"' in settings
    r = await hosted.request("PUT", url + "/limits", headers=AUTH, json={"quotaBytes": None, "plan": None})
    assert r.json()["limits"]["quotaBytes"] is None and r.json()["limits"]["renderPriority"] == 1
    for bad in ({"quotaBytes": -1}, {"quotaBytes": True}, {"renderPriority": None}, {"isAdmin": True}, {"plan": ""}, []):
        assert (await hosted.request("PUT", url + "/limits", headers=AUTH, json=bad)).status == 400, bad
    assert (await hosted.get("/api/service/accounts/999", headers=AUTH)).status == 404


async def test_ticket(app, client, hosted):
    r = await client.get("/account/plan")
    target = urlsplit(r.header("location"))
    assert r.status == 303 and target.netloc == "pay.example.org" and r.header("referrer-policy") == "no-referrer"
    body, mac = parse_qs(target.query)["ticket"][0].split(".")
    want = hmac.new(KEY.encode(), b"docwizard-ticket:" + body.encode(), hashlib.sha256).digest()
    assert base64.urlsafe_b64decode(mac + "=") == want
    claims = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    assert claims["id"] == await me(app) and 0 < claims["exp"] - time.time() <= 61 and len(claims["nonce"]) > 16
    assert (await hosted.get("/account/plan")).header("location").startswith("/login")


async def test_render_time_runs_out(client, app):
    fake_runs(app)
    pid = await new_project(client)
    uid = await me(app)
    await app.db.execute("UPDATE users SET render_seconds_month = 100 WHERE id = ?", (uid,))
    policy = await app.renderer.owner_policy(pid)
    assert not policy["time_used"]
    await app.renderer.charge_time(uid, 60)
    await app.renderer.charge_time(uid, 45)
    policy = await app.renderer.owner_policy(pid)
    assert policy["time_used"] and (await app.quotas.render_time(uid))["used"] == 105
    for target, preview in (("pdf-latex", False), ("html", True)):
        with pytest.raises(HTTPError) as exc:
            app.renderer.check_time(policy, target, preview)
        assert exc.value.status == 429 and exc.value.code == "render_time_used"
    app.renderer.check_time(policy, "docx", False)  # people can always get their work out
    # A new month starts at zero.
    await app.db.execute("UPDATE render_usage SET month = '2020-01'")
    assert not (await app.renderer.owner_policy(pid))["time_used"]


async def test_account_numbers_are_never_given_out_twice(app):
    """Otherwise a new account would inherit what a service keeps under the number of a deleted one."""
    first = await app.db.write(lambda c: users.create(c, "first", None))
    last = await app.db.write(lambda c: users.create(c, "last", None))
    await app.db.write(lambda c: c.execute("DELETE FROM users WHERE id IN (?, ?)", (first, last)))
    assert await app.db.write(lambda c: users.create(c, "new", None)) == last + 1
