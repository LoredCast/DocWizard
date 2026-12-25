"""deploy/fetch_tools.py tries a download again when the server is busy, and only then."""

import email.message
import hashlib
import importlib.util
import io
import urllib.error
from pathlib import Path

import pytest

SPEC = importlib.util.spec_from_file_location("fetch_tools", Path(__file__).parents[2] / "deploy" / "fetch_tools.py")
fetch_tools = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(fetch_tools)
DIGEST = hashlib.sha256(b"tool").hexdigest()


def http_error(code, **headers):
    msg = email.message.Message()
    for name, value in headers.items():
        msg[name.replace("_", "-")] = value
    return urllib.error.HTTPError("https://example.org/tool", code, "no", msg, None)


@pytest.fixture
def server(monkeypatch):
    """Answers with the listed errors and bodies in turn; returns them and the waits."""
    answers, waits = [], []

    def urlopen(url, timeout):
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return io.BytesIO(answer)

    monkeypatch.setattr(fetch_tools.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(fetch_tools.time, "sleep", waits.append)
    return answers, waits


def test_tries_again_when_the_server_is_busy(server, tmp_path):
    answers, waits = server
    answers += [http_error(429), http_error(503, Retry_After="60"), ConnectionResetError(), b"tool"]
    fetch_tools._download("https://example.org/tool", tmp_path / "tool", DIGEST)
    assert (tmp_path / "tool").read_bytes() == b"tool"
    assert waits == [5, 60, 45]


def test_a_long_retry_after_is_capped(server, tmp_path):
    answers, waits = server
    answers += [http_error(429, Retry_After="86400"), b"tool"]
    fetch_tools._download("https://example.org/tool", tmp_path / "tool", DIGEST)
    assert waits == [fetch_tools.MAX_WAIT]


def test_gives_up(server, tmp_path):
    answers, waits = server
    answers += [http_error(404)]
    with pytest.raises(urllib.error.HTTPError):
        fetch_tools._download("https://example.org/tool", tmp_path / "tool", DIGEST)
    assert waits == []
    answers += [http_error(429)] * 5
    with pytest.raises(urllib.error.HTTPError):
        fetch_tools._download("https://example.org/tool", tmp_path / "tool", DIGEST)
    assert len(waits) == len(fetch_tools.RETRY_SECONDS) and not answers


def test_a_wrong_file_is_refused(server, tmp_path):
    answers, waits = server
    answers += [b"something else"]
    with pytest.raises(SystemExit):
        fetch_tools._download("https://example.org/tool", tmp_path / "tool", DIGEST)
    assert waits == []
