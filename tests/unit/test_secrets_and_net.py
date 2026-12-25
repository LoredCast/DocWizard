"""Secret storage and the outbound request policy (§15)."""

import http.server
import socket
import threading
import time

import pytest

from dokwizard import netpolicy, secretbox
from dokwizard.secretbox import SecretBox, SecretError


def test_seal_and_open_bind_the_row():
    box = SecretBox(secretbox._parse(secretbox.new_key_line()))
    sealed = box.seal("app-password", "sync_targets:1")
    assert "app-password" not in sealed and sealed.startswith("v1.")
    assert box.open(sealed, "sync_targets:1") == "app-password"
    with pytest.raises(SecretError):
        box.open(sealed, "sync_targets:2")  # moved to another row
    tampered = sealed[:-4] + ("AAAA" if not sealed.endswith("AAAA") else "BBBB")
    with pytest.raises(SecretError):
        box.open(tampered, "sync_targets:1")


def test_old_keys_still_open_after_rotation():
    old_line = secretbox.new_key_line()
    old = SecretBox(secretbox._parse(old_line))
    sealed = old.seal("token")
    new = SecretBox(secretbox._parse(secretbox.new_key_line() + "\n" + old_line))
    assert new.open(sealed) == "token" and new.needs_rotation(sealed)
    assert not new.needs_rotation(new.seal("token"))


def test_rotate_reencrypts_columns(cfg):
    from dokwizard.db.database import Database

    cfg.data_dir.mkdir(parents=True, exist_ok=True)
    db = Database(cfg.db_path, "full")
    db.open()
    try:
        box = SecretBox.from_config(cfg)
        assert (cfg.data_dir / "secret.key").stat().st_mode & 0o777 == 0o600
        db.write_sync(lambda c: c.execute(
            "INSERT INTO users(id, username, display_name) VALUES (1, 'u', 'U')"))
        db.write_sync(lambda c: c.execute(
            "INSERT INTO projects(id, owner_id, name, layout_id) VALUES ('p1', 1, 'P', 'default')"))
        db.write_sync(lambda c: c.execute(
            "INSERT INTO sync_targets(id, project_id, kind, base_url, remote_path, username, secret_enc)"
            " VALUES (1, 'p1', 'webdav', 'https://dav.example', '/', 'u', ?)",
            (box.seal("pw", "sync_targets:1"),)))
        assert secretbox.rotate(cfg, db) == 1
        fresh = SecretBox.from_config(cfg)
        value = db.read_sync(lambda c: c.execute("SELECT secret_enc FROM sync_targets").fetchone()[0])
        assert not fresh.needs_rotation(value) and fresh.open(value, "sync_targets:1") == "pw"
    finally:
        db.close()


class _Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/redirect-private":
            self.send_response(302)
            self.send_header("Location", "http://10.0.0.1/")
            self.end_headers()
            return
        if self.path == "/big":
            body = b"x" * 5000
        else:
            body = f"host={self.headers['Host']} auth={self.headers.get('Authorization')}".encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


@pytest.fixture
def local_server():
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server.server_address[1]
    server.shutdown()


def test_private_addresses_are_refused(local_server):
    policy = netpolicy.Policy()
    for url in (f"http://127.0.0.1:{local_server}/", "http://169.254.169.254/latest/meta-data",
                "http://[::1]/", "http://10.1.2.3/", "http://[::ffff:127.0.0.1]/", "http://100.64.0.1/"):
        with pytest.raises(netpolicy.PolicyError):
            policy.fetch("GET", url)
    with pytest.raises(netpolicy.PolicyError):
        policy.fetch("GET", "file:///etc/passwd")
    with pytest.raises(netpolicy.PolicyError):
        policy.fetch("GET", "http://user:pw@example.org/")


def test_allowed_hosts_and_pinned_connection(local_server):
    # "nextcloud.lan" doesn't exist in DNS: the request only works because the
    # connection goes to the address the policy checked, with the original Host header.
    resolver = lambda host, port: ["127.0.0.1"]  # noqa: E731
    policy = netpolicy.Policy(["nextcloud.lan"], resolver=resolver)
    r = policy.fetch("GET", f"http://nextcloud.lan:{local_server}/", headers={"Authorization": "Basic x"})
    assert r.status == 200 and r.text() == f"host=nextcloud.lan:{local_server} auth=Basic x"
    # Networks can be allowed too.
    assert netpolicy.Policy(["127.0.0.0/8"]).fetch("GET", f"http://127.0.0.1:{local_server}/").status == 200
    # Size limits.
    with pytest.raises(netpolicy.FetchError):
        policy.fetch("GET", f"http://nextcloud.lan:{local_server}/big", max_bytes=1000)
    # Redirects are checked again.
    with pytest.raises(netpolicy.PolicyError):
        policy.fetch("GET", f"http://nextcloud.lan:{local_server}/redirect-private")


def test_one_bad_address_refuses_the_host():
    policy = netpolicy.Policy(resolver=lambda host, port: ["93.184.216.34", "127.0.0.1"])
    with pytest.raises(netpolicy.PolicyError):
        policy.check("mixed.example", 443)


def test_ipv6_addresses_that_stand_for_ipv4_ones():
    def check(address, allow=()):
        return netpolicy.Policy(list(allow), resolver=lambda host, port: [address]).check("host.example", 443)

    for address in ("64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "::7f00:1", "::ffff:10.0.0.1", "2002:7f00:1::", "::", "::1"):
        with pytest.raises(netpolicy.PolicyError):
            check(address)
    assert check("64:ff9b::808:808") == "64:ff9b::808:808"  # 8.8.8.8 on a network with only IPv6
    assert check("64:ff9b::a00:1", ["10.0.0.1"])


def _raw_server(answer):
    """A server that runs *answer* on each connection."""
    listener = socket.create_server(("127.0.0.1", 0))

    def serve():
        while True:
            try:
                conn, _ = listener.accept()
            except OSError:
                return
            with conn:
                try:
                    answer(conn)
                except OSError:
                    pass

    threading.Thread(target=serve, daemon=True).start()
    return listener


@pytest.mark.parametrize("head", [b"HTTP/1.1 200 OK\r\nX-Slow: ", b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n",
                                  b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n", b""])
@pytest.mark.parametrize("scheme", ["http", "https"])
def test_a_slow_answer_ends_at_the_deadline(head, scheme):
    """One byte now and then never reaches the timeout for a single wait."""
    def drip(conn):
        conn.sendall(head)
        while True:
            conn.sendall(b"\x16" if scheme == "https" else b"x")
            time.sleep(0.05)

    listener = _raw_server(drip if head or scheme == "http" else lambda conn: time.sleep(5))
    started = time.monotonic()
    try:
        with pytest.raises(netpolicy.FetchError):
            netpolicy.Policy(["127.0.0.1"]).fetch("GET", f"{scheme}://127.0.0.1:{listener.getsockname()[1]}/", total=0.5)
    finally:
        listener.close()
    assert time.monotonic() - started < 3


def test_a_name_server_that_doesnt_answer(monkeypatch):
    monkeypatch.setattr(netpolicy, "DNS_TIMEOUT", 0.2)
    monkeypatch.setattr(netpolicy.socket, "getaddrinfo", lambda *a, **k: time.sleep(5))
    started = time.monotonic()
    with pytest.raises(netpolicy.PolicyError):
        netpolicy.Policy().check("slow.example", 443)
    assert time.monotonic() - started < 3


def test_credentials_stay_with_the_host_and_with_https(monkeypatch):
    seen = []
    answers = {}

    def once(self, method, url, headers, body, timeout, deadline, max_bytes):
        seen.append((url, headers))
        status, location = answers.get(url, (200, None))
        found = {"location": location} if location else {}
        return netpolicy.Response(status, found, b"", url)

    monkeypatch.setattr(netpolicy.Policy, "_once", once)
    secret = {"Authorization": "Bearer x", "Zotero-API-Key": "k", "Accept": "text/csv"}
    for target, kept in (("https://a.example/b", True), ("http://a.example/b", False), ("https://b.example/", False)):
        answers["https://a.example/"] = (302, target)
        netpolicy.Policy().fetch("GET", "https://a.example/", headers=secret)
        url, headers = seen[-1]
        assert url == target and headers["Accept"] == "text/csv"
        assert ("Authorization" in headers, "Zotero-API-Key" in headers) == (kept, kept)
    # A form with a client secret isn't sent on either.
    answers["https://a.example/"] = (307, "https://b.example/")
    with pytest.raises(netpolicy.FetchError):
        netpolicy.Policy().fetch("POST", "https://a.example/", body=b"client_secret=x")
