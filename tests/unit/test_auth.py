import pytest

from dokwizard.auth import passwords, permissions
from dokwizard.auth.throttle import TokenBucket
from dokwizard.http.request import HTTPError


def test_password_roundtrip_and_format():
    h = passwords.hash_password("a long passphrase", log_n=10)
    assert h.startswith("scrypt$10$8$1$")
    assert passwords.verify_password("a long passphrase", h)
    assert not passwords.verify_password("a long passphrasE", h)
    assert not passwords.verify_password("x", "garbage")


def test_password_policy():
    assert passwords.check_policy("short") is not None
    assert passwords.check_policy("password1234") is not None
    assert passwords.check_policy("janedoe12345", username="janedoe12345") is not None
    assert passwords.check_policy("a sensible passphrase") is None


def test_permissions_matrix():
    assert permissions.can("viewer", "read")
    assert not permissions.can("viewer", "edit")
    assert not permissions.can("commenter", "edit")
    assert permissions.can("editor", "edit")
    assert not permissions.can("editor", "manage_members")
    assert permissions.can("owner", "manage_members")
    with pytest.raises(HTTPError) as e:
        permissions.require(None, "read")
    assert e.value.status == 404
    with pytest.raises(HTTPError) as e:
        permissions.require("viewer", "edit")
    assert e.value.status == 403


def test_token_bucket():
    b = TokenBucket(2, 1)
    assert b.allow("k", now=0) and b.allow("k", now=0)
    assert not b.allow("k", now=0)
    assert b.allow("k", now=1.5)


async def test_login_logout_and_csrf(app):
    from tests.asgi_client import Client
    from dokwizard.auth import users

    pw = passwords.hash_password("correct horse battery")
    await app.db.write(lambda c: users.create(c, "ali", pw))
    cl = Client(app)
    r = await cl.get("/")
    assert r.status == 303 and r.header("location").startswith("/login")
    r = await cl.post("/login", form={"username": "ali", "password": "nope", "next": "/"})
    assert r.status == 400 and "wrong" in r.text
    me = await cl.login("ali", "correct horse battery")
    assert me["user"]["username"] == "ali"
    # A cross-site POST is refused.
    r = await cl.post("/settings/profile", form={"display_name": "X"}, origin="https://evil.example")
    assert r.status == 403
    # Missing CSRF token is refused.
    token, cl.csrf = cl.csrf, None
    r = await cl.post("/settings/profile", form={"display_name": "X"})
    assert r.status == 403
    r = await cl.post("/settings/profile", form={"display_name": "Ali B", "_csrf": token, "theme": "light"})
    assert r.status == 303
    cl.csrf = token
    r = await cl.get("/settings")
    assert 'data-theme="light"' in r.text and "Ali B" in r.text
    r = await cl.post("/logout", form={"_csrf": token})
    assert r.status == 303
    assert (await cl.get("/api/me")).status == 401


async def test_security_headers(client):
    r = await client.get("/")
    csp = r.header("content-security-policy")
    assert "script-src 'self' 'nonce-" in csp and "frame-ancestors 'none'" in csp
    assert r.header("x-content-type-options") == "nosniff"


async def test_register_open(app):
    from tests.asgi_client import Client

    cl = Client(app)
    r = await cl.post("/register", form={"username": "newbie", "display_name": "New", "password": "short"})
    assert r.status == 400
    r = await cl.post("/register", form={"username": "newbie", "display_name": "New", "password": "a decent passphrase"})
    assert r.status == 303
    assert (await cl.get("/api/me")).json()["user"]["username"] == "newbie"


def test_config_derives_same_origin_preview_for_non_loopback_host():
    from dokwizard import config

    cfg = config.load(None, env={"DOKWIZARD_SERVER_PUBLIC_URL": "https://write.example.org"})
    assert cfg.app_origin == "https://write.example.org"
    assert cfg.preview_origin == "https://write.example.org"
    assert cfg.server.preview_url == "https://write.example.org/_preview"

    explicit = config.load(None, env={
        "DOKWIZARD_SERVER_PUBLIC_URL": "https://write.example.org",
        "DOKWIZARD_SERVER_PREVIEW_URL": "https://pub.example.org/_preview",
    })
    assert explicit.preview_origin == "https://pub.example.org"


def test_request_handles_comma_separated_forwarded_headers():
    from dokwizard.http.request import Request

    req = Request({
        "type": "http", "method": "GET", "path": "/", "scheme": "http",
        "headers": [(b"host", b"write.example.org"), (b"x-forwarded-proto", b"https"), (b"x-forwarded-proto", b"http")],
    }, None)
    assert req.scheme == "https"
    assert req.origin == "https://write.example.org"


def test_client_ip_ignores_what_the_client_sent():
    from dokwizard.http.clientip import client_ip, parse_networks, throttle_key

    trusted = parse_networks("private_ranges")
    # The outer proxy appends the real address after the client's invention; Caddy appends the outer proxy.
    assert client_ip("6.6.6.6, 203.0.113.9, 172.18.0.1", "", trusted) == "203.0.113.9"
    # A proxy that replaces the header, and proxies that write ports.
    assert client_ip("203.0.113.9", "", trusted) == "203.0.113.9"
    assert client_ip("6.6.6.6, 203.0.113.9:4711, [::1]:80", "", trusted) == "203.0.113.9"
    # Nothing in between is ours: the peer itself is the client, whatever it says.
    assert client_ip("6.6.6.6", "203.0.113.9", trusted) == "203.0.113.9"
    # Everyone on the local network: the furthest address.
    assert client_ip("192.168.1.20", "172.18.0.1", trusted) == "192.168.1.20"
    assert client_ip("", "", trusted) == "" and client_ip("nonsense, 10.0.0.1", "", trusted) == "10.0.0.1"
    # A public proxy counts once it is listed.
    chain = "6.6.6.6, 203.0.113.9, 198.51.100.7"
    assert client_ip(chain, "172.18.0.1", trusted) == "198.51.100.7"
    assert client_ip(chain, "172.18.0.1", parse_networks("private_ranges 198.51.100.0/24")) == "203.0.113.9"
    with pytest.raises(ValueError):
        parse_networks("nginx")
    # An IPv6 client has a whole /64 to pick addresses from.
    assert throttle_key("2001:db8:1:2::5") == throttle_key("2001:db8:1:2:ffff::1") != throttle_key("2001:db8:1:3::5")
    assert throttle_key("::ffff:203.0.113.9") == "::ffff:203.0.113.9" and throttle_key("") == ""


def test_flooding_does_not_reset_the_throttle(monkeypatch):
    from dokwizard.auth import throttle

    monkeypatch.setattr(throttle, "MAX_KEYS", 1000)
    t = throttle.LoginThrottle()
    while t.allow("victim", "192.0.2.1"):
        pass
    assert not t.allow("victim", "192.0.2.2")
    # One address with ever new names: refused before they are remembered.
    for i in range(3000):
        t.allow(f"junk{i}", "198.51.100.1")
    assert len(t.per_account._buckets) < 100
    # Many addresses.
    for i in range(3000):
        t.allow(f"more{i}", f"10.0.{i // 250}.{i % 250}")
    assert len(t.per_account._buckets) <= 1000 and len(t.per_ip._buckets) <= 1000
    assert not t.allow("victim", "192.0.2.3")
    # Names as long as a form allows aren't kept.
    t.allow("x" * 60_000, "192.0.2.4")
    assert max(map(len, t.per_account._buckets)) <= throttle.MAX_KEY_LENGTH
