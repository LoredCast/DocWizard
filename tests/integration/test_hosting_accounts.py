"""Registration for open servers: throttling, email confirmation and the anti-bot hook (§13.2)."""

import re
import time

from dokwizard.auth.throttle import LoginThrottle
from tests.asgi_client import Client


def link_in(message, route="verify"):
    url = re.search(rf"(http\S+/{route}/\S+)", message.get_content()).group(1)
    return "/" + url.split("://", 1)[1].split("/", 1)[1]


async def register(app, username, email="", ip="198.51.100.1", **extra):
    cl = Client(app)
    r = await cl.post("/register", form={"username": username, "display_name": "", "email": email,
                                         "password": "a long enough password", **extra},
                      headers={"x-forwarded-for": ip})
    return cl, r


async def until(done):
    """Wait for something that happens after the answer."""
    import asyncio

    for _ in range(200):
        if done():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("nothing happened")


async def csrf_of(client, path="/settings"):
    page = await client.get(path)
    return re.search(r'name="_csrf" value="([^"]+)"', page.text).group(1)


def test_register_buckets_are_per_address_and_email():
    t = LoginThrottle()
    # Many people at once, each from their own address: nobody is turned away.
    assert all(t.allow_register(f"10.0.{i // 250}.{i % 250}", f"user{i}@example.org") for i in range(200))
    # One address runs out after 10, while another one is unaffected.
    assert all(t.allow_register("192.0.2.1", f"x{i}@example.org") for i in range(10))
    assert not t.allow_register("192.0.2.1", "late@example.org")
    assert t.allow_register("192.0.2.2", "late@example.org")
    # One email address can't be tried from many addresses.
    assert all(t.allow_register(f"203.0.113.{i}", "Same@Example.org ") for i in range(3))
    assert not t.allow_register("203.0.113.99", "same@example.org")
    # Password reset requests have buckets of their own.
    assert all(t.allow_forgot(f"10.1.0.{i}", f"u{i}") for i in range(50))


async def test_parallel_registrations_are_not_globally_throttled(app):
    # Before, every registration shared one "register" bucket: the 11th person was refused.
    for i in range(15):
        _, r = await register(app, f"student{i}", ip=f"198.51.100.{i + 1}")
        assert r.status == 303, (i, r.text[:300])
    # The same address is still limited.
    statuses = [(await register(app, f"burst{i}", ip="198.51.100.200"))[1].status for i in range(11)]
    assert statuses[:10] == [303] * 10 and statuses[10] == 429


async def test_email_confirmation_gates_publishing(app):
    sent = []
    app.mail.transport = sent.append
    await app.set_setting("require_email_verification", True)

    # The address is required, must look like one and must be free.
    _, r = await register(app, "nomail")
    assert r.status == 400 and "Enter your email address" in r.text
    _, r = await register(app, "badmail", email="not-an-address")
    assert r.status == 400 and "doesn" in r.text
    ada, r = await register(app, "ada", email="Ada@Example.org")
    assert r.status == 303 and r.header("location") == "/?verify=sent"
    assert len(sent) == 1 and sent[0]["To"] == "Ada@Example.org"

    # Unconfirmed: the home page says so, and publishing answers with a clear message.
    assert "Confirm your email address to publish" in (await ada.get("/")).text
    ada.csrf = (await ada.get("/api/me")).json()["csrf"]
    r = await ada.post("/api/projects", json={"name": "Essay"})
    assert r.status == 201, r.text
    doc, pid = r.json()["mainDocument"], r.json()["id"]
    r = await ada.request("PUT", f"/api/documents/{doc}/publication", json={"visibility": "unlisted"})
    assert r.status == 403 and r.json()["error"]["code"] == "email_unverified"
    assert "Confirm your email address" in r.json()["error"]["message"]
    r = await ada.request("PUT", f"/api/projects/{pid}/sync", json={"kind": "webdav", "url": "https://dav.example.org"})
    assert r.status == 403 and r.json()["error"]["code"] == "email_unverified"

    # Opening the link only shows a button; confirming works once.
    path = link_in(sent[0])
    page = await Client(app).get(path)
    assert page.status == 200 and "Ada@Example.org" in page.text
    row = await app.db.fetchone("SELECT email_verified_at FROM users WHERE username = 'ada'")
    assert row["email_verified_at"] is None
    r = await ada.post(path, form={"_csrf": await csrf_of(ada)})
    assert r.status == 303 and "email-verified" in r.header("location")
    assert (await Client(app).post(path, form={})).status == 404
    assert "Confirmed" in (await ada.get("/settings")).text
    r = await ada.request("PUT", f"/api/documents/{doc}/publication", json={"visibility": "unlisted"})
    assert r.status != 403, r.text


async def test_verify_links_expire(app):
    sent = []
    app.mail.transport = sent.append
    bea, _ = await register(app, "bea", email="bea@example.org")
    await app.db.execute("UPDATE account_tokens SET expires_at = ? WHERE purpose = 'verify'", (time.time() - 1,))
    path = link_in(sent[0])
    assert (await Client(app).get(path)).status == 404
    assert (await bea.post(path, form={"_csrf": await csrf_of(bea)})).status == 404
    # A new link can be sent from the settings.
    r = await bea.post("/settings/email", form={"_csrf": await csrf_of(bea), "action": "resend"})
    assert r.status == 303 and len(sent) == 2
    r = await bea.post(link_in(sent[1]), form={"_csrf": await csrf_of(bea)})
    assert r.status == 303
    assert (await app.db.fetchone("SELECT email_verified_at FROM users WHERE username = 'bea'"))[0] is not None


async def test_changing_the_email_needs_the_new_address_confirmed(app):
    sent = []
    app.mail.transport = sent.append
    cleo, _ = await register(app, "cleo", email="cleo@example.org")
    await cleo.post(link_in(sent[0]), form={"_csrf": await csrf_of(cleo)})
    csrf = await csrf_of(cleo)
    r = await cleo.post("/settings/email", form={"_csrf": csrf, "email": "new@example.org", "current": "wrong"})
    assert r.status == 400 and "current password is wrong" in r.text
    r = await cleo.post("/settings/email", form={"_csrf": csrf, "email": "new@example.org",
                                                 "current": "a long enough password"})
    assert r.status == 303 and sent[-1]["To"] == "new@example.org"
    # The old address stays until the new one is confirmed.
    row = await app.db.fetchone("SELECT email, email_verified_at FROM users WHERE username = 'cleo'")
    assert row["email"] == "cleo@example.org" and row["email_verified_at"] is not None
    assert "Waiting for confirmation: new@example.org" in (await cleo.get("/settings")).text
    await cleo.post(link_in(sent[-1]), form={"_csrf": csrf})
    row = await app.db.fetchone("SELECT email, email_verified_at FROM users WHERE username = 'cleo'")
    assert row["email"] == "new@example.org" and row["email_verified_at"] is not None


async def test_optional_email_without_mail(app):
    # Without [smtp] and without the setting, registration works as before, with or without an address.
    _, r = await register(app, "dora")
    assert r.status == 303 and r.header("location") == "/"
    _, r = await register(app, "emil", email="emil@example.org")
    assert r.status == 303
    row = await app.db.fetchone("SELECT email, email_verified_at FROM users WHERE username = 'emil'")
    assert row["email"] == "emil@example.org" and row["email_verified_at"] is None


async def test_admin_cannot_require_confirmation_without_mail(app, client):
    page = await client.get("/admin/settings")
    csrf = re.search(r'name="_csrf" value="([^"]+)"', page.text).group(1)
    form = {"_csrf": csrf, "registration": "open", "guest_max_role": "editor", "min_password_length": "12",
            "default_layout": "default", "allow_private_outbound": "", "require_email_verification": "1"}
    r = await client.post("/admin/settings", form=form)
    assert r.status == 400 and "Set up mail first" in r.text
    assert "scratch" not in page.text.lower()
    app.mail.transport = [].append
    r = await client.post("/admin/settings", form=form)
    assert r.status == 303 and app.policy("require_email_verification") is True


async def test_anti_bot_check_on_register_and_forgot(app, cfg):
    cfg.security.captcha_provider = "turnstile"
    cfg.security.captcha_site_key = "site-key"
    cfg.security.captcha_secret = "secret"
    answers = []
    app.captcha_verifier = lambda answer, ip: answers.append((answer, ip)) or answer == "ok"
    page = await Client(app).get("/register")
    assert 'class="cf-turnstile" data-sitekey="site-key"' in page.text
    assert "challenges.cloudflare.com" in page.header("content-security-policy")
    # Other pages don't load the provider.
    assert "cloudflare" not in (await Client(app).get("/login")).header("content-security-policy")
    _, r = await register(app, "robot")
    assert r.status == 400 and "not a robot" in r.text
    _, r = await register(app, "robot", **{"cf-turnstile-response": "nope"})
    assert r.status == 400
    _, r = await register(app, "human", **{"cf-turnstile-response": "ok"})
    assert r.status == 303 and answers[-1] == ("ok", "198.51.100.1")
    app.mail.transport = [].append
    r = await Client(app).post("/forgot", form={"identifier": "human"})
    assert r.status == 400 and "not a robot" in r.text
    r = await Client(app).post("/forgot", form={"identifier": "human", "cf-turnstile-response": "ok"})
    assert r.status == 200 and "If an account" in r.text


async def test_migration_keeps_existing_addresses_confirmed(db):
    from dokwizard.auth import users

    uid = db.write_sync(lambda c: users.create(c, "old", None, email="old@example.org", email_verified=True))
    row = db.read_sync(lambda c: c.execute("SELECT email_verified_at FROM users WHERE id = ?", (uid,)).fetchone())
    assert row[0] is not None
    # The rebuilt token table takes the new purpose.
    db.write_sync(lambda c: c.execute("INSERT INTO account_tokens(token_hash, user_id, purpose, expires_at,"
                                      " pending_email) VALUES ('h', ?, 'verify', 0, 'x@example.org')", (uid,)))


def test_config_files_from_older_releases_still_load(tmp_path):
    from dokwizard import config

    path = tmp_path / "dokwizard.toml"
    path.write_text('[accounts]\nregistration = "open"\nscratch_projects = true\n')
    cfg = config.load(path, env={})
    assert cfg.accounts.registration == "open" and not hasattr(cfg.accounts, "scratch_projects")
    path.write_text('[accounts]\nrequire_email_verification = true\n')
    try:
        config.load(path, env={})
    except ValueError as exc:
        assert "smtp" in str(exc)
    else:
        raise AssertionError("require_email_verification without [smtp] should not load")


async def test_login_limit_holds_against_made_up_addresses(app):
    """The outer proxy appends to X-Forwarded-For, so an attacker controls what comes first (§7.2)."""
    cl = Client(app)
    statuses = [(await cl.post("/login", form={"username": f"user{i}", "password": "x"}, headers={
        "x-forwarded-for": f"6.6.6.{i}, 203.0.113.9, 172.18.0.1"})).status for i in range(31)]
    assert statuses[:30] == [400] * 30 and statuses[30] == 429


async def test_who_has_an_account_is_only_told_to_the_address(app):
    sent = []
    app.mail.transport = sent.append
    ada, _ = await register(app, "ada", email="ada@example.org")
    await ada.post(link_in(sent[0]), form={"_csrf": await csrf_of(ada)})

    # Someone tries Ada's address, someone else a free one: everything they see is the same.
    seen = []
    for name, email in (("eve", "ADA@example.org"), ("bob", "bob@example.org")):
        cl, r = await register(app, name, email=email)
        page = (await cl.get("/settings")).text
        assert f"Waiting for confirmation: {email}" in page and "Send the confirmation link again" in page
        row = await app.db.fetchone("SELECT email FROM users WHERE username = ?", (name,))
        seen.append((r.status, r.header("location"), row["email"]))
        r = await cl.post("/settings/email", form={"_csrf": await csrf_of(cl), "action": "resend"})
        seen[-1] += (r.status, r.header("location"))
    assert seen[0] == seen[1] == (303, "/?verify=sent", None, 303, "/settings?saved=email-sent#email")

    # Ada learns about it, and there is no link that would hand over the address.
    notes = [m for m in sent[1:] if m["To"].lower() == "ada@example.org"]
    assert len(notes) == 2 and all("already belongs to your account ada" in m.get_content() for m in notes)
    assert not any("/verify/" in m.get_content() for m in notes)

    # Changing the address in the settings answers the same way.
    app.throttle.register_email._buckets.clear()  # three mails to an address are the limit
    bob = Client(app)
    await bob.login("bob", "a long enough password")
    r = await bob.post("/settings/email", form={"_csrf": await csrf_of(bob), "email": "ada@example.org",
                                                "current": "a long enough password"})
    assert r.status == 303 and "already belongs" in sent[-1].get_content()


async def test_forgot_answers_before_it_looks(app):
    """The time to send a mail would tell that there is an account."""
    import asyncio

    sent = []
    app.mail.transport = sent.append
    dora, _ = await register(app, "dora", email="dora@example.org")
    await dora.post(link_in(sent.pop()), form={"_csrf": await csrf_of(dora)})
    release = asyncio.Event()
    send = app.mail.send

    async def slow(*args):
        await release.wait()
        await send(*args)

    app.mail.send = slow
    r = await asyncio.wait_for(Client(app).post("/forgot", form={"identifier": "dora"}), 5)
    assert "If an account" in r.text and not sent
    release.set()
    await until(lambda: sent)
    assert "/reset/" in sent[0].get_content()


async def test_passwords_cant_be_guessed_through_the_settings(app):
    finn, _ = await register(app, "finn")
    csrf = await csrf_of(finn)
    for _ in range(10):
        r = await finn.post("/settings/password", form={"_csrf": csrf, "current": "wrong", "new": "another long password"})
        assert "current password is wrong" in r.text
    r = await finn.post("/settings/password", form={"_csrf": csrf, "current": "a long enough password",
                                                    "new": "another long password"})
    assert r.status == 400 and "Too many attempts" in r.text


async def test_sessions_end_however_much_they_are_used(app):
    gina, _ = await register(app, "gina")

    async def age(days):
        await app.db.execute("UPDATE sessions SET created_at = ?, last_seen_at = ?",
                             (time.time() - days * 86400, time.time() - 3600))

    await age(29)
    assert (await gina.get("/api/me")).json()["user"]["username"] == "gina"
    left = (await app.db.fetchone("SELECT expires_at FROM sessions"))[0] - time.time()
    assert 0 < left <= 86400  # not another 14 days
    await age(31)
    await gina.get("/api/me")
    assert (await gina.get("/api/me")).status == 401


async def test_admins_need_two_step_login_by_default(app, client):
    from dokwizard import config

    assert config.load(None, env={}).accounts.require_totp_for_admins
    app.cfg.accounts.require_totp_for_admins = True
    r = await client.get("/admin/settings")
    assert r.status == 303 and "totp=required" in r.header("location")
    assert (await client.get("/settings")).status == 200
    hans, _ = await register(app, "hans")
    assert (await hans.get("/")).status == 200
